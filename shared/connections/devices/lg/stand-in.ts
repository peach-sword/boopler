import { createSocket } from "node:dgram";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ServerWebSocket } from "bun";

import { madeUpTvs } from "./find.ts";

/*
 * A made-up TV that behaves like one of LG's, on this computer alone. To try it with the program:
 *
 *   bun shared/connections/devices/lg/stand-in.ts          one TV. It says yes to everybody who asks
 *   bun shared/connections/devices/lg/stand-in.ts --two    two TVs, and nobody has given them a name
 *   bun shared/connections/devices/lg/stand-in.ts --no     it says no, and with --wait, it says nothing
 *
 * The program looks for them with `--made-up-tvs`, see `boopler/main.ts`. What the TV gets to hear is printed here.
 *
 * It answers as LG's own code for other people's apps expects it: https://github.com/ConnectSDK/Connect-SDK-Android-Core
 * What only real TVs know is from Home Assistant's library and from what its people have recorded, such as this one, by an OLED65C9:
 * https://github.com/home-assistant-libs/aiowebostv, https://github.com/home-assistant/core/issues/193166
 */

type Payload = Readonly<Record<string, unknown>>;
type Asked = {
  readonly id: string;
  readonly type: string;
  readonly uri?: string;
  readonly payload?: Payload;
};

const secondScreen = "urn:lge-com:service:webos-second-screen:1";
const withColons = (own: string) => own.toUpperCase().replaceAll(/..(?!$)/g, "$&:");

/** Many TVs make their own certificate, and nobody knows who signed it. */
export const newCertificate = async () => {
  const folder = await mkdtemp(join(tmpdir(), "made-up-tv-"));
  const [key, cert] = [join(folder, "key.pem"), join(folder, "cert.pem")];
  try {
    // The one on a Mac writes the whole curve into the key instead of its name, and Bun can't read that.
    await Bun.$`openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -pkeyopt ec_param_enc:named_curve -nodes -keyout ${key} -out ${cert} -days 3650 -subj /CN=LGwebOSTV`.quiet();
    return { key: await Bun.file(key).text(), cert: await Bun.file(cert).text() };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
};

export type Answers = "yes" | "no" | "nothing";

export const startTv = async ({
  number = 1,
  name = "[LG] webOS TV OLED55C1",
  host = "127.0.0.1",
  // Any free ones. Real TVs have 3001 for talking and 1900 for being found.
  port = 0,
  findPort = 0,
  wakePort = 0,
  log = () => undefined,
}: {
  // From 1 to 9. No two TVs have the same one.
  readonly number?: number;
  readonly name?: string;
  readonly host?: string;
  readonly port?: number;
  readonly findPort?: number;
  readonly wakePort?: number;
  readonly log?: (what: string) => void;
} = {}) => {
  // On this computer, it's asked directly. In a network, the question goes to everybody.
  const isAlone = host === "127.0.0.1";
  const everywhere = isAlone ? host : "0.0.0.0";
  const id = `2f1c9a40-made-0up0-tv00-00000000000${number}`;
  const itself = `made-up-tv-${number}`;
  const its = { cable: `a823feaabb${number}1`, wifi: `a823feaabb${number}2` };
  let certificate = await newCertificate();
  const now = {
    isOn: true,
    volume: 12,
    isMuted: false,
    app: "com.webos.app.hdmi1",
    isPlaying: true,
    channel: "",
    // What the people in front of it say when somebody asks.
    says: "yes" as Answers,
    // Such as a sound bar. Then it still says a number, but nobody can set one.
    hasOwnSpeaker: false,
    // "Turn on via Wi-Fi", in its settings.
    wakes: true,
    // For so long, it lets nobody in after it has been turned on.
    bootMs: 0,
    // Some stay in the network when they're off. Old ones have no word for that.
    isAlwaysReady: false,
    isOld: false,
    // What it says about itself. While it's on its way to standby, it still calls itself "Active".
    power: { state: "Active" } as { readonly state: string; readonly processing?: string },
    // Somebody searches, and a firewall drops its answer.
    isHidden: false,
    // How it calls itself. With another one, it's as if another TV had its address now.
    itself,
    // Until it has put its lists together. With a thousand channels, that takes a moment.
    listMs: 0,
    // How many talk to it right now.
    lines: 0,
    keys: new Set<string>(),
    // Whoever comes back gets a new key, and the old one doesn't count any more.
    changesKeys: false,
  };
  const inputs = [
    { id: "HDMI_1", label: "HDMI 1", appId: "com.webos.app.hdmi1", connected: true },
    { id: "HDMI_2", label: "PlayStation", appId: "com.webos.app.hdmi2", connected: true },
  ];
  const apps = [
    { id: "netflix", title: "Netflix" },
    { id: "youtube.leanback.v4", title: "YouTube" },
    { id: "com.webos.app.livetv", title: "Live TV" },
  ];
  const channels = [
    {
      channelId: "1_1",
      channelName: "SRF 1 HD",
      channelNumber: "1",
      majorNumber: 1,
      minorNumber: 0,
    },
    { channelId: "1_2", channelName: "3sat", channelNumber: "2", majorNumber: 2, minorNumber: 0 },
  ];

  const does: Readonly<Record<string, (payload: Payload) => object | string | undefined>> = {
    "com.webos.service.tvpower/power/getPowerState": () =>
      now.isOld ? "404 no such service or method" : now.power,
    "com.webos.applicationManager/getForegroundAppInfo": () => ({ appId: now.app }),
    "com.webos.applicationManager/listLaunchPoints": () => ({ launchPoints: apps }),
    "com.webos.service.connectionmanager/getinfo": () => ({
      wiredInfo: { macAddress: withColons(its.cable) },
      wifiInfo: { macAddress: withColons(its.wifi) },
    }),
    "tv/getExternalInputList": () => ({ devices: inputs }),
    "tv/getChannelList": () => ({ channelList: channels }),
    "audio/getVolume": () => ({
      volumeStatus: {
        volume: now.volume,
        maxVolume: 100,
        muteStatus: now.isMuted,
        soundOutput: now.hasOwnSpeaker ? "external_arc" : "tv_speaker",
        ...(now.hasOwnSpeaker ? { volumeSyncable: false } : {}),
      },
    }),
    "audio/setVolume": ({ volume }) => {
      if (now.hasOwnSpeaker) return "500 it can't do that with this loudspeaker";
      now.volume = Number(volume);
      return {};
    },
    "audio/volumeUp": () => {
      now.volume += 1;
      now.isMuted = false;
      return {};
    },
    "audio/volumeDown": () => {
      now.volume -= 1;
      return {};
    },
    "audio/setMute": ({ mute }) => {
      now.isMuted = mute === true;
      return {};
    },
    "media.controls/play": () => {
      now.isPlaying = true;
      return {};
    },
    "media.controls/pause": () => {
      now.isPlaying = false;
      return {};
    },
    "media.controls/stop": () => {
      now.isPlaying = false;
      return {};
    },
    "system.launcher/launch": ({ id: app }) => {
      if (!apps.some((one) => one.id === app)) return "404 no such app";
      now.app = String(app);
      return {};
    },
    "tv/switchInput": ({ inputId }) => {
      const input = inputs.find((one) => one.id === inputId);
      if (!input) return "404 no such input";
      now.app = input.appId;
      return {};
    },
    "tv/openChannel": ({ channelId }) => {
      if (!channels.some((one) => one.channelId === channelId)) return "404 no such channel";
      now.channel = String(channelId);
      now.app = "com.webos.app.livetv";
      return {};
    },
    "system/turnOff": () => {
      // In standby, the same request turns it on.
      if (now.power.state !== "Active") {
        now.power = { state: "Active" };
        return {};
      }
      if (now.isAlwaysReady) {
        now.power = { state: "Active", processing: "Request Active Standby" };
        // It never answers that.
        return undefined;
      }
      setTimeout(() => turnOff(), 5);
      return {};
    },
  };

  let readyAt = 0;
  type Line = ServerWebSocket<{ isIn: boolean }>;
  const say = (line: Line, message: object) => void line.send(JSON.stringify(message));
  const register = (line: Line, { id: request, payload }: Asked) => {
    const enter = (key: string) => {
      line.data.isIn = true;
      say(line, { type: "registered", id: request, payload: { "client-key": key } });
    };
    const enterAnew = () => {
      const fresh = crypto.randomUUID().replaceAll("-", "");
      now.keys.add(fresh);
      enter(fresh);
    };
    if (Date.now() < readyAt)
      return say(line, {
        type: "error",
        id: request,
        error: "400 prevent registering your device with TV",
        payload: {},
      });
    const key = String(payload?.["client-key"] ?? "");
    if (now.keys.has(key)) {
      if (!now.changesKeys) return enter(key);
      now.keys.delete(key);
      return enterAnew();
    }
    log("somebody asks");
    say(line, {
      type: "response",
      id: request,
      payload: { pairingType: "PROMPT", returnValue: true },
    });
    if (now.says === "nothing") return;
    setTimeout(() => {
      if (now.says === "no")
        return say(line, {
          type: "error",
          id: request,
          error: "403 User denied access",
          payload: "",
        });
      enterAnew();
    }, 40);
  };
  const hear = async (line: Line, asked: Asked) => {
    if (!now.isOn) return;
    const { id: request, payload = {}, type, uri = "" } = asked;
    if (type === "hello")
      // Without the number of the question. Everything else has it.
      return say(line, {
        type: "hello",
        payload: {
          protocolVersion: 1,
          deviceType: "tv",
          deviceOS: "webOS",
          deviceOSVersion: "4.1.0",
          deviceOSReleaseVersion: "4.10.2",
          deviceUUID: now.itself,
          pairingTypes: ["PIN", "PROMPT", "COMBINED"],
        },
      });
    if (type === "register") return register(line, asked);
    const what = uri.replace("ssap://", "");
    if (!line.data.isIn)
      return say(line, {
        type: "error",
        id: request,
        error: "401 insufficient permissions",
        payload: {},
      });
    log(`${what} ${JSON.stringify(payload)}`);
    if (now.listMs && /list|getinfo/i.test(what)) await Bun.sleep(now.listMs);
    const doIt = does[what];
    const answer = doIt ? doIt(payload) : "404 no such service or method";
    if (!answer) return;
    if (typeof answer === "string")
      return say(line, { type: "error", id: request, error: answer, payload: {} });
    say(line, { type: "response", id: request, payload: { returnValue: true, ...answer } });
  };

  const listen = (at: number) =>
    Bun.serve<{ isIn: boolean }, never>({
      hostname: host,
      port: at,
      tls: certificate,
      fetch: (request, server) =>
        server.upgrade(request, { data: { isIn: false } })
          ? undefined
          : new Response("Hello world"),
      websocket: {
        open: () => void (now.lines += 1),
        close: () => void (now.lines -= 1),
        message: (line, text) => hear(line, JSON.parse(String(text)) as Asked),
      },
    });
  let talking: ReturnType<typeof listen> | undefined = listen(port);
  const at = talking.port!;
  const page = Bun.serve({
    hostname: host,
    port: 0,
    fetch: () =>
      new Response(
        `<?xml version="1.0"?><root><device><friendlyName>${name}</friendlyName></device></root>`,
      ),
  });

  /** Some fall asleep without a word to whoever talks to them. */
  const turnOff = ({ isSilent = false } = {}) => {
    now.isOn = false;
    log("it's off");
    void talking?.stop(!isSilent);
    talking = undefined;
  };
  const turnOn = () => {
    if (now.isOn) return;
    now.isOn = true;
    now.power = { state: "Active" };
    readyAt = Date.now() + now.bootMs;
    log("it's on");
    talking = listen(at);
  };

  const finding = createSocket({ type: "udp4", reuseAddr: true });
  // In a network, it answers from its own address, also if this computer has several. And there one can ask it alone.
  const answering = isAlone ? finding : createSocket({ type: "udp4", reuseAddr: true });
  const hearSearch = (message: Buffer, from: { address: string; port: number }) => {
    const text = message.toString();
    if (!now.isOn || now.isHidden) return;
    if (!text.startsWith("M-SEARCH") || !text.includes(secondScreen)) return;
    const answer = [
      "HTTP/1.1 200 OK",
      "CACHE-CONTROL: max-age=1800",
      `LOCATION: http://${host}:${page.port}/`,
      `ST: ${secondScreen}`,
      `USN: uuid:${id}::${secondScreen}`,
      "",
      "",
    ].join("\r\n");
    answering.send(answer, from.port, from.address);
  };
  finding.on("message", hearSearch);
  await new Promise<void>((resolve) => finding.bind(findPort, everywhere, resolve));
  if (!isAlone) {
    finding.addMembership("239.255.255.250", host);
    answering.on("message", hearSearch);
    await new Promise<void>((resolve) => answering.bind(findPort, host, resolve));
  }
  // It hears its own number sixteen times in a row, and wakes up.
  const waking = createSocket({ type: "udp4", reuseAddr: true });
  waking.on("message", (message) => {
    const text = message.toString("hex");
    const isIts = Object.values(its).some((own) => text === `${"ff".repeat(6)}${own.repeat(16)}`);
    if (!isIts || !now.wakes) return;
    if (now.isOn) now.power = { state: "Active" };
    else setTimeout(turnOn, 50);
  });
  await new Promise<void>((resolve) => waking.bind(wakePort, everywhere, resolve));

  return {
    now,
    port: at,
    findPort: finding.address().port,
    wakePort: waking.address().port,
    turnOff,
    turnOn,
    /** As after an update. */
    newCertificate: async () => {
      certificate = await newCertificate();
      turnOff();
      turnOn();
    },
    stop: () => {
      finding.close();
      if (!isAlone) answering.close();
      waking.close();
      void talking?.stop(true);
      void page.stop(true);
    },
  };
};
export type MadeUpTv = Awaited<ReturnType<typeof startTv>>;

const has = (option: string) => process.argv.includes(option);
if (import.meta.main) {
  const names = has("--two") ? ["OLED55C1", "UP75006LF"] : ["OLED55C1"];
  for (const [at, model] of names.entries()) {
    const tv = await startTv({
      ...madeUpTvs[at]!,
      number: at + 1,
      name: `[LG] webOS TV ${model}`,
      log: (what) => console.log(`${model}: ${what}`),
    });
    if (has("--no")) tv.now.says = "no";
    if (has("--wait")) tv.now.says = "nothing";
  }
  console.log(`Made-up: ${names.join(" and ")}. Stop with Ctrl+C.`);
}
