import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { findOnDisk, shortName, usualStores, type ModelOnDisk } from "./files.ts";
import type { Found, FoundModel } from "./find.ts";
import { aisHere, asleep, staysHere, suggestOne, type Tried } from "./here.ts";
import { nameIn, portsInMac, socketsInLinux } from "./listening.ts";
import { madeUpHome, put } from "./made-up.ts";
import { isOllamaInLinux, othersOnMac } from "./only-ollama.ts";
import { ownOffersFor } from "./own-models.ts";
import { chipsInLinux, chipsInNvidia, type Chip } from "./speed.ts";

// What he finds on this computer, and what he makes of it. All of it is made up, in a folder that goes away again.

const inFolder = async (check: (folder: string) => Promise<void>) => {
  const folder = await mkdtemp(join(tmpdir(), "boopler-local-"));
  try {
    await check(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
};
const [strong, weak]: readonly (readonly Chip[])[] = [
  [{ kind: "inside", isStrong: true }],
  [{ kind: "inside", isStrong: false }],
];
const card = (gigabytes: number): readonly Chip[] => [{ kind: "card", bytes: gigabytes * 2 ** 30 }];
const ofMemory = (gigabytes: number) => gigabytes * 2 ** 30;

const running = (
  name: string,
  models: readonly Partial<FoundModel>[],
  { isProven = false, runsThem = true }: Partial<Pick<Found, "isProven" | "runsThem">> = {},
): Found => ({
  kind: "other",
  name,
  url: `http://${name}`,
  runsThem,
  isProven,
  models: models.map((one) => ({ id: one.name!, name: one.name!, isLoaded: false, ...one })),
});
const file = (program: string, name: string, gigabytes: number): ModelOnDisk => ({
  architecture: "a",
  canUseTools: true,
  program,
  name,
  path: `/${program}/${name}`,
  bytes: gigabytes * 1e9,
});
/** What he suggests, and why. */
const pick = (
  programs: readonly Found[],
  files: readonly ModelOnDisk[],
  tried: Readonly<Record<string, Tried>> = {},
  memory = 32,
) => {
  const all = aisHere(programs, files);
  const one = suggestOne(all, {
    chips: strong!,
    memoryBytes: ofMemory(memory),
    tried,
  });
  return one && `${all.find(({ id }) => id === one.id)!.name}: ${one.why}`;
};
const names = (programs: readonly Found[], files: readonly ModelOnDisk[]) =>
  aisHere(programs, files).map(({ name, program }) => `${name} in ${program}`);

/** One line of `/proc/net/tcp`. */
const line = (port: number, state: "0A" | "01", user: number, id: number) =>
  `   0: 0100007F:${port.toString(16).toUpperCase().padStart(4, "0")} 0100007F:C350 ${state} 00000000:00000000 00:00000000 00000000  ${user}        0 ${id}`;

/** What AMD's chips say about themselves. */
const units = (simds: number, mhz: number, version: number) =>
  `cpu_cores_count 0\nsimd_count ${simds}\ngfx_target_version ${version}\nmax_engine_clk_fcompute ${mhz}\n`;
/** What he offers to somebody who has nothing yet. */
const offers = (chips: readonly Chip[], gigabytes: number) =>
  ownOffersFor(chips, ofMemory(gigabytes)).map(
    ({ isQuick, model: { name } }) => `${name.replace("Gemma 4 ", "")}${isQuick ? "" : ", slow"}`,
  );

export const localChecks: Readonly<Record<string, () => Promise<void>>> = {
  "he understands how a computer lists its open ports": async () => {
    const linux = `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0100007F:04D2 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 1
   1: 00000000:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 2
   2: 6801A8C0:20FB 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 3
   3: 0100007F:2CAA 0100007F:9999 01 00000000:00000000 00:00000000 00000000  1000        0 4
   4: 00000000000000000000000001000000:2CAB 00000000000000000000000000000000:0000 0A 0 0 0 0 0 5
   5: 0000000000000000FFFF00000100007F:2CAC 00000000000000000000000000000000:0000 0A 0 0 0 0 0 6`;
    const all = socketsInLinux(linux);
    const open = all.filter(({ listens }) => listens).map(({ port }) => port);
    assert.deepEqual(open, [1234, 8080, 11435, 11436]);
    const [one] = all.filter(({ listens }) => !listens);
    assert.deepEqual(one, { port: 11434, listens: false, user: "1000", id: "4" });
    const mac = `Active Internet connections (including servers)
Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)
tcp6       0      0  fe80::6c0a:3fff:.52349 *.*                    LISTEN
tcp46      0      0  *.8081                 *.*                    LISTEN
tcp4       0      0  192.168.1.107.8444     *.*                    LISTEN
tcp4       0      0  127.0.0.1.11434        *.*                    LISTEN
tcp4       0      0  127.0.0.1.11434        127.0.0.1.50000        ESTABLISHED`;
    assert.deepEqual(portsInMac(mac), [8081, 11434]);
  },

  "he calls a program by its name": async () => {
    const called = [
      ["/opt/home-llm/home-llm", "--port", "8080"],
      ["/Applications/LM Studio.app/Contents/MacOS/LM Studio"],
      ["/usr/bin/python3.13", "-u", "-m", "mlx_lm.server", "--port", "8080"],
      ["python3", "/home/me/textgen/server.py", "--api"],
      ["/home/me/.venv/bin/python", "/home/me/.venv/bin/vllm", "serve"],
      ["python3", "-m", "sglang.launch_server", "--port", "8080"],
      // These only bring somebody to another program.
      ["ssh", "-L", "11434:localhost:11434", "gpu"],
      ["sshd: me@pts/0"],
      ["/usr/bin/docker-proxy", "-proto", "tcp", "-host-port", "11434"],
      ["python3", "server.py"],
      [],
    ].map(nameIn);
    assert.deepEqual(called, [
      "home-llm",
      "LM Studio",
      "mlx_lm",
      "textgen",
      "vllm",
      "sglang",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  },

  "he knows Ollama by the file that really runs, and not by its name": () =>
    inFolder(async (root) => {
      const program = async (
        id: number,
        user: number,
        [path, real = path]: readonly [string, string?],
        has: readonly number[] = [],
      ) => {
        const at = join(root, `${id}`);
        await put(join(at, "cmdline"), `${path}\0serve`);
        await put(join(at, "status"), `Name:\tx\nUid:\t${user}\t${user}\t${user}\t${user}\n`);
        // Linux only shows people the files of their own programs.
        if (user !== 1000) return;
        await symlink(real, join(at, "exe"));
        await mkdir(join(at, "fd"));
        await Promise.all(has.map((one) => symlink(`socket:[${one}]`, join(at, `fd/${one}`))));
      };
      const ours = "/usr/local/bin/ollama";
      const lines = [
        // Somebody runs it themselves. Then after an update, and something that only calls itself Ollama.
        [line(1001, "0A", 1000, 10), line(1001, "01", 1000, 11)],
        [line(1002, "0A", 1000, 20)],
        [line(1003, "0A", 1000, 30)],
        // It listens there, but the other end of this connection is somebody else's.
        [line(1004, "0A", 1000, 40), line(1004, "01", 0, 41)],
        // A service, and nobody has taken this connection yet.
        [line(1005, "0A", 961, 50), line(1005, "01", 961, 51)],
        [line(1006, "0A", 1000, 60), line(1006, "01", 0, 0)],
        // The system only says whose these are: another service with more than Ollama, root, and another person.
        [line(1007, "0A", 962, 70)],
        [line(1008, "0A", 0, 80)],
        [line(1009, "0A", 1001, 90)],
        // Something that spreads questions over several computers, in a folder with the right name.
        [line(1010, "0A", 963, 95)],
        // Another service that calls itself Ollama.
        [line(1011, "0A", 964, 97)],
      ];
      const accounts = join(root, "passwd");
      const users = [
        ...[961, 962, 963].map((id) => `ollama:x:${id}:${id}::/usr/share/ollama:/bin/false`),
        "web:x:964:964:ollama:/srv/ollama:/bin/false",
      ];
      await put(accounts, users.join("\n"));
      await put(join(root, "net/tcp"), lines.flat().join("\n"));
      await Promise.all([
        program(100, 1000, [ours], [10, 11]),
        program(200, 1000, [ours, `${ours} (deleted)`], [20]),
        program(300, 1000, ["ollama", "/usr/bin/python3.13"], [30]),
        program(400, 1000, [ours], [40]),
        program(500, 961, [ours]),
        program(501, 961, ["/usr/local/lib/ollama/llama-server"]),
        program(600, 1000, [ours], [60]),
        program(700, 962, [ours]),
        program(701, 962, ["/usr/bin/ssh"]),
        program(800, 0, [ours]),
        program(900, 1001, [ours]),
        program(950, 963, ["/opt/ollama/venv/bin/python"]),
        program(970, 964, [ours]),
      ]);
      const answers: unknown[] = [];
      for (let port = 1001; port <= 1012; port += 1)
        answers.push(await isOllamaInLinux(port, root, accounts));
      assert.deepEqual(answers, [
        true,
        true,
        false,
        false,
        true,
        undefined,
        false,
        false,
        false,
        false,
        false,
        // Nobody is there.
        false,
      ]);

      // On a Mac: the ends of two connections, and one that a program of somebody else has taken.
      const mac = `p10
f4
n127.0.0.1:11434
f7
n127.0.0.1:11434->127.0.0.1:50001
p99
f5
n127.0.0.1:50001->127.0.0.1:11434`;
      assert.deepEqual(othersOnMac(mac, 11434, 99), [10]);
      const hidden = `${mac}\nf6\nn127.0.0.1:50002->127.0.0.1:11434`;
      assert.equal(othersOnMac(hidden, 11434, 99), undefined);
      assert.equal(othersOnMac(mac, 11434, 98), undefined);
    }),

  "he finds the models that somebody has downloaded already": () =>
    inFolder(async (home) => {
      await madeUpHome(home);
      const { files, needed } = await findOnDisk(await usualStores(home, {}, false));
      assert.deepEqual(
        files
          .map(({ bytes, name, program }) => `${name}, ${program}, ${bytes / 1e9} GB`)
          .toSorted(),
        [
          "Jan v3 4B, Jan, 2.5 GB",
          "Llama 4 Scout 17B 16E, Hugging Face, 30 GB",
          "Ministral 3 8B, Docker, 5.2 GB",
          "Qwen3.5 9B, LM Studio, 5.7 GB",
          "gemma4:e4b, Ollama, 5.5 GB",
        ],
      );
      const scout = files.find(({ architecture }) => architecture === "llama4");
      assert.deepEqual(scout?.experts, { all: 16, used: 1 });
      assert.deepEqual(needed.toSorted(), ["LM Studio", "Ollama"]);
      assert.deepEqual(await findOnDisk({ ollama: [home], huggingFace: [], others: [] }), {
        files: [],
        needed: [],
      });
      assert.equal(shortName("gemma-4-26B-A4B-it-qat-UD-Q4_K_XL.gguf"), "gemma 4 26B A4B");
      assert.equal(shortName("mistralai/Ministral-3-8B-Instruct-2512"), "Ministral 3 8B 2512");
    }),

  "he goes with what somebody already has": async () => {
    const [qwen, gemma, dense] = [
      file("Ollama", "qwen3.5:9b", 5.7),
      file("LM Studio", "gemma 4 E4B", 4.2),
      file("LM Studio", "mistral 24B", 14),
    ];
    assert.equal(pick([], []), undefined);
    assert.equal(pick([], [qwen]), "qwen3.5:9b: fits");
    // It did well in our long test, and the large one would be slow.
    assert.equal(pick([], [dense, qwen, gemma]), "gemma 4 E4B: known");
    // What's in memory already comes before that, also if nobody knows how dense it is.
    const mine = running("vLLM", [{ name: "mine", isLoaded: true }]);
    assert.equal(pick([mine], [gemma]), "mine: runs");
    // One that could only pass it on comes after that, though.
    const other = running("home-llm", [{ name: "other", isLoaded: true }], { runsThem: false });
    assert.equal(pick([other], [gemma]), "gemma 4 E4B: known");
    assert.equal(pick([other], []), "other: runs");
    // The same one at the end of a tunnel is another one.
    const [here, there] = [true, false].map((isProven) =>
      aisHere([running("Ollama", [{ name: "mine" }], { isProven })], []).map(({ id, its }) => [
        id,
        staysHere(its),
      ]),
    );
    assert.deepEqual(here, [["http://Ollama mine", true]]);
    assert.deepEqual(there, [["http://Ollama mine ?", false]]);
    // What it really did on this computer counts most.
    const [good, bad] = [
      { right: 5, all: 5, isSlow: false },
      { right: 2, all: 5, isSlow: false },
    ];
    assert.equal(pick([mine], [qwen, gemma], { [qwen.path]: good }), "qwen3.5:9b: passed");
    assert.equal(pick([mine], [qwen], { "http://vLLM mine ?": bad }), "qwen3.5:9b: fits");
    assert.equal(pick([], [gemma], { [gemma.path]: { ...good, isSlow: true } }), undefined);
    // Our server couldn't start it at all.
    const nothing = { right: 0, all: 0, isSlow: false };
    assert.equal(pick([], [gemma], { [gemma.path]: nothing }), undefined);
    // Too small to do anything right, too dense for this computer, and slow without a reason to hope.
    assert.equal(pick([], [file("Jan", "tiny", 0.8), file("Jan", "huge", 25), dense]), undefined);

    // Whoever has the program open sees each of its models once.
    const ollama = running("Ollama", [
      { name: "qwen3.5:9b" },
      { name: "embeds", canUseTools: false },
    ]);
    assert.deepEqual(names([ollama], [qwen, gemma]), [
      "qwen3.5:9b in Ollama",
      "gemma 4 E4B in LM Studio",
    ]);
    const server = running("llama.cpp", [{ name: "gemma 4 E4B" }]);
    assert.deepEqual(names([server], [gemma]), ["gemma 4 E4B in llama.cpp"]);
    assert.deepEqual(asleep([ollama], { needed: ["LM Studio", "Ollama"] }), ["LM Studio"]);
  },

  "he says before a download whether it should be fast": () =>
    inFolder(async (folder) => {
      const computer = async (
        name: string,
        device: Readonly<Record<string, string>>,
        {
          amd,
          driver,
          icd = "radeon_icd.json",
        }: { amd?: string; driver?: string; icd?: string } = {},
      ) => {
        const root = join(folder, name);
        const its = join(root, "sys/class/drm/card1/device");
        await Promise.all([
          // A screen that isn't one.
          mkdir(join(root, "sys/class/drm/card0/device"), { recursive: true }),
          mkdir(join(root, "sys/class/drm/card1-HDMI-A-1"), { recursive: true }),
          ...Object.entries(device).map(([one, says]) => put(join(its, one), `${says}\n`)),
          put(join(root, "usr/share/vulkan/icd.d", icd), "{}"),
          ...(amd ? [put(join(root, "sys/class/kfd/kfd/topology/nodes/1/properties"), amd)] : []),
        ]);
        if (driver) await symlink(`../../../bus/pci/drivers/${driver}`, join(its, "driver"));
        return chipsInLinux(root, async () => "8188\n");
      };
      const inside = { vendor: "0x1002", mem_info_vram_total: "536870912" };
      // A Ryzen AI 9 / Radeon 890M Linux laptop, as sysfs describes it.
      assert.deepEqual(
        await computer("laptop", inside, { amd: units(32, 2_900, 110_500) }),
        strong,
      );
      assert.deepEqual(await computer("old", inside, { amd: units(32, 2_000, 90_012) }), weak);
      const xt = { vendor: "0x1002", mem_info_vram_total: String(16 * 2 ** 30) };
      assert.deepEqual(await computer("card", xt), card(16));
      const intel = { vendor: "0x8086" };
      const icd = "intel_icd.x86_64.json";
      assert.deepEqual(await computer("xe", intel, { icd, driver: "xe" }), strong);
      assert.deepEqual(await computer("i915", intel, { icd, driver: "i915" }), weak);
      assert.deepEqual(await computer("nvidia", { vendor: "0x10de" }, { icd: "nvidia_icd.json" }), [
        { kind: "card", bytes: 8_188 * 2 ** 20 },
      ]);
      // Without its driver, the processor has to do it.
      assert.deepEqual(await computer("no driver", xt, { icd: "lvp_icd.json" }), []);
      assert.deepEqual(await chipsInLinux(join(folder, "nothing")), []);
      assert.deepEqual(chipsInNvidia("24564\n[N/A]\n"), [
        { kind: "card", bytes: 24_564 * 2 ** 20 },
        { kind: "inside", isStrong: true },
      ]);

      // One suggestion and one button, unless the better one would be slow.
      assert.deepEqual(offers(strong!, 64), ["26B"]);
      assert.deepEqual(offers(strong!, 16), ["E4B"]);
      assert.deepEqual(offers(card(24), 32), ["26B"]);
      assert.deepEqual(offers(card(8), 32), ["E4B", "26B, slow"]);
      assert.deepEqual(offers(weak!, 32), ["E4B, slow", "26B, slow"]);
      assert.deepEqual(offers([], 16), ["E4B, slow"]);
      assert.deepEqual(offers(strong!, 8), []);
    }),
};
