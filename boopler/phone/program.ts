import { hmac, random, sha256 } from "../../boop/crypto.ts";
import { startRound } from "../../boop/pair.ts";
import { createGiver, type Gift } from "../../shared/alone/give.ts";
import type { Answer } from "../../shared/alone/handover.ts";
import { makePackage } from "../../shared/alone/package.ts";
import { firstMarks } from "../../shared/alone/start.ts";
import { colors, thinkingColors, type Battery, type Room } from "../app/state.ts";
import { toHex } from "./hex.ts";
import { meet, Unheard, type Connection, type Play } from "./meet.ts";
import type {
  KeyProblem,
  PhoneAction,
  PhoneBoopler,
  PhoneState,
  PressProblem,
  Step,
  WifiProblem,
} from "./state.ts";
import { Trouble } from "./trouble.ts";

/** Everything that only the phone itself can do. In a browser, a stand-in does it. */
export interface Phone {
  /**
   * Shows the phone's own sheet as soon as a new one is awake, and connects once somebody has tapped on it. It throws `Trouble` if that
   * doesn't work, and stops when the signal says so.
   */
  find(signal: AbortSignal): Promise<Connection>;
  play: Play;
  /** The phone's keychain. There's a key in what it keeps, so it belongs nowhere else. */
  load(): Promise<string | undefined>;
  save(kept: string): Promise<void>;
  /** Asks OpenAI whether a key works, which costs nothing. */
  checkKey(key: string): Promise<KeyProblem | undefined>;
  /** Such as `Europe/Zurich`. */
  timeZone: string;
  /** What people call a room in the language of the phone. */
  nameOf(room: Room): string;
}

/** What stays on the phone. */
interface Kept {
  version: 1;
  booplers: PhoneBoopler[];
  key?: string;
  /** So that nobody types it again for the next one. A hidden one is never in the list of what he sees. */
  wifi?: { name: string; password: string; isHidden: boolean };
  /** The fingerprints of all keys that one of them may still have. Whoever knows it can change him, see `knows` in `give.ts`. */
  fingerprints: string[];
}

/** As on the software's page. */
const { green: color } = colors;
const { peach: thinkingColor } = thinkingColors;

const keyShape = /^sk-[A-Za-z0-9_-]{20,300}$/;
const bytesOf = (text: string) => new TextEncoder().encode(text);
const digest = async (bytes: Uint8Array) => toHex(await sha256(bytes));
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The city is enough for the weather and everything else nearby, and nobody has to allow anything for it. */
export const placeFrom = (timeZone: string) => timeZone.split("/").at(-1)!.replaceAll("_", " ");

/** Something that this app can't read any more is the same as nothing. */
function readKept(saved: string | undefined): Kept {
  let nothing: Kept = { version: 1, booplers: [], fingerprints: [] };
  try {
    return saved ? { ...nothing, ...(JSON.parse(saved) as Partial<Kept>) } : nothing;
  } catch {
    return nothing;
  }
}

/** Extracts a clean battery state from a Boopler's `here` handover answer. */
function batteryOf({
  battery: percent,
  isCharging,
}: Pick<Extract<Answer, { is: "here" }>, "battery" | "isCharging">): Battery | undefined {
  if (typeof percent === "number" && Number.isInteger(percent) && percent >= 0 && percent <= 100)
    return { percent, isCharging: isCharging === true };
  return isCharging === true ? { isCharging: true } : undefined;
}

const problemOf = (error: unknown): PressProblem =>
  error instanceof Trouble ? error.problem : error instanceof Unheard ? "unheard" : "lost";

const unreachableProblems = new Set<PressProblem>(["closed", "nobody", "lost", "no-bluetooth"]);

/** How long a paired Boopler stays awake in setup mode after a hold (matching `newOneTimes.awakeMs`). */
const awakeWindowMs = 3 * 60_000;

/** The app without its page: it sets up a new one, refreshes status, and keeps what the next one needs. */
export async function openPhoneProgram(phone: Phone, onChange: (state: PhoneState) => void) {
  let kept = readKept(await phone.load());
  let step: Step | null = null;
  let unreachable = new Set<PhoneBoopler["id"]>();
  let awakeUntil = new Map<PhoneBoopler["id"], number>();
  let running: AbortController | undefined;
  let waiting: ((action: PhoneAction) => boolean) | undefined;

  const isStillAwake = (id: PhoneBoopler["id"]) => (awakeUntil.get(id) ?? 0) > Date.now();
  const markAwake = (id: PhoneBoopler["id"]) => awakeUntil.set(id, Date.now() + awakeWindowMs);

  const state = (): PhoneState => {
    let now = Date.now();
    let awakeEntries = [...awakeUntil]
      .filter(([, until]) => until > now)
      .map(([id, until]) => [id, new Date(until).toISOString()] as const);
    return {
      booplers: kept.booplers,
      step,
      ...(unreachable.size > 0 ? { unreachable: [...unreachable] } : {}),
      ...(awakeEntries.length > 0 ? { awakeUntil: Object.fromEntries(awakeEntries) } : {}),
    };
  };
  async function keep(changes: Partial<Kept>) {
    let next = { ...kept, ...changes };
    await phone.save(JSON.stringify(next));
    kept = next;
    onChange(state());
  }
  /** Throws once somebody has stopped it, so nothing that was still going on can bring its step back. */
  function show(next: Step, signal: AbortSignal) {
    signal.throwIfAborted();
    step = next;
    onChange(state());
  }

  /** Waits until somebody does one of these on the page. */
  function wantsOne<Do extends PhoneAction["do"]>(wanted: readonly Do[], signal: AbortSignal) {
    return new Promise<Extract<PhoneAction, { do: Do }>>((resolve, reject) => {
      signal.throwIfAborted();
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      waiting = (action) => {
        if (!wanted.includes(action.do as Do)) return false;
        waiting = undefined;
        resolve(action as Extract<PhoneAction, { do: Do }>);
        return true;
      };
    });
  }

  /** Waits until somebody does this on the page. */
  function wants<Do extends PhoneAction["do"]>(wanted: Do, signal: AbortSignal) {
    return wantsOne([wanted], signal);
  }

  async function askForKey(signal: AbortSignal) {
    let problem: KeyProblem | undefined;
    if (kept.key) {
      // Somebody may have deleted it at OpenAI since the last one. Then this is where they can give a new one.
      show({ is: "connecting" }, signal);
      problem = await phone.checkKey(kept.key);
      if (problem !== "refused") return;
    }
    do {
      show({ is: "key", isChecking: false, ...(problem && { problem }) }, signal);
      let key = (await wants("use-key", signal)).key.trim();
      show({ is: "key", isChecking: true }, signal);
      problem = keyShape.test(key) ? await phone.checkKey(key) : "shape";
      signal.throwIfAborted();
      // With its fingerprint, this phone gets in wherever that key is already: after a connection that broke, or if the owner has a new phone. The
      // keychain may be locked.
      let mark = await digest(bytesOf(key));
      let fingerprints = [...new Set([...kept.fingerprints, mark])];
      problem ??= await keep({ key, fingerprints }).then(
        () => undefined,
        () => "failed" as const,
      );
    } while (problem);
  }

  /** What he gets for this room. */
  function everythingFor(room: Room): Gift {
    let { timeZone } = phone;
    let name = phone.nameOf(room);
    let home = { place: placeFrom(timeZone), timeZone, room: name };
    let packageFor = (known?: readonly string[]) => bytesOf(makePackage(home, new Date(), known));
    return {
      settings: { name, color, thinkingColor, offAfterSeconds: 30, quieterDb: 0 },
      parts: [
        { part: "key", content: bytesOf(kept.key!) },
        // He may have been in his box for months, and then his program is older than this app.
        { part: "package", content: packageFor(), older: packageFor(firstMarks) },
      ],
    };
  }

  /** From the first message until he has everything. */
  async function setUp(
    connection: Connection,
    round: ReturnType<typeof startRound>,
    signal: AbortSignal,
  ) {
    show({ is: "connecting" }, signal);
    let met = await meet(connection, round, phone.play, wait);
    show({ is: "which" }, signal);
    let { quarters } = await wants("looks-like", signal);
    show({ is: "connecting" }, signal);
    try {
      met.looksLike(quarters);
    } catch {
      throw new Trouble("stranger");
    }

    let giver = createGiver({
      exchange: met.exchange,
      sha256: digest,
      hmac: async (key, text) => toHex(await hmac(key, text)),
      knows: kept.fingerprints,
      wait,
    });
    let him = await giver.tell();
    if (!him) throw new Trouble("failed");
    if (him.asks) throw new Trouble("taken");

    let networks = await giver.networks();
    let isSeen = (name: string) => networks.includes(name);
    /** Nobody types it again. */
    let wifi = kept.wifi && (kept.wifi.isHidden || isSeen(kept.wifi.name)) ? kept.wifi : undefined;
    let problem: WifiProblem | undefined;
    let room: Room | undefined;
    for (;;) {
      if (!wifi) {
        let { name: known } = kept.wifi ?? {};
        show(
          { is: "wifi", networks, ...(known && { known }), ...(problem && { problem }) },
          signal,
        );
        let { name, password } = await wants("join", signal);
        let isAsBefore = password === "" && name === known;
        wifi = isAsBefore ? kept.wifi! : { name, password, isHidden: !isSeen(name) };
      }
      show({ is: "wifi", networks, joins: wifi.name }, signal);
      let how = await giver.join(wifi.name, wifi.password);
      if (how === "joined") {
        await keep({ wifi });
        if (!room) {
          show({ is: "room" }, signal);
          ({ room } = await wants("live-in", signal));
        }
        show({ is: "room", room }, signal);
        let end = await giver.give(everythingFor(room));
        if (end.isKept) break;
        if (end.why !== "no-internet" && end.why !== "no-wifi") throw new Trouble("failed");
        problem = "no-internet";
      } else problem = how === "wrong-password" || how === "not-there" ? how : "failed";
      wifi = undefined;
    }
    let id = `b-${toHex(random(4))}`;
    let { number } = him;
    let battery = batteryOf(him);
    let batteryAt = battery ? new Date().toISOString() : undefined;
    for (let old of kept.booplers)
      if (old.number === number) {
        unreachable.delete(old.id);
        awakeUntil.delete(old.id);
      }
    let others = kept.booplers.filter((one) => one.number !== number);
    await keep({
      booplers: [
        ...others,
        { id, number, room, color, thinkingColor, ...(battery ? { battery, batteryAt } : {}) },
      ],
    });
  }

  async function knownFingerprints() {
    if (kept.fingerprints.length > 0 || !kept.key) return kept.fingerprints;
    return [await digest(bytesOf(kept.key))];
  }

  /** Reconnects to an already-paired Boopler over Bluetooth solely to refresh his battery reading. */
  async function checkOne(
    connection: Connection,
    round: ReturnType<typeof startRound>,
    target: PhoneBoopler,
    signal: AbortSignal,
  ) {
    show({ is: "connecting", for: "check", room: target.room }, signal);
    let met = await meet(connection, round, phone.play, wait);
    show({ is: "which", for: "check", room: target.room }, signal);
    let { quarters } = await wants("looks-like", signal);
    show({ is: "connecting", for: "check", room: target.room }, signal);
    try {
      met.looksLike(quarters);
    } catch {
      throw new Trouble("stranger");
    }

    let giver = createGiver({
      exchange: met.exchange,
      sha256: digest,
      hmac: async (key, text) => toHex(await hmac(key, text)),
      knows: await knownFingerprints(),
      wait,
    });
    let him = await giver.tell();
    if (!him) throw new Trouble("failed");
    if (him.asks) throw new Trouble("taken");

    let match = kept.booplers.find((one) => one.number === him.number);
    if (!match) {
      await giver.leave();
      throw new Trouble("wrong-one");
    }

    let battery = batteryOf(him);
    let batteryAt = battery ? new Date().toISOString() : undefined;
    unreachable.delete(match.id);
    awakeUntil.delete(match.id);
    await keep({
      booplers: kept.booplers.map((one) =>
        one.id === match.id
          ? {
              id: one.id,
              number: one.number,
              room: one.room,
              color: one.color,
              thinkingColor: one.thinkingColor,
              ...(battery ? { battery, batteryAt } : {}),
            }
          : one,
      ),
    });
    await giver.leave();
    if (match.id !== target.id) throw new Trouble("wrong-one");
  }

  async function add(signal: AbortSignal) {
    await askForKey(signal);
    let round = startRound();
    let problem: PressProblem | undefined;
    for (;;) {
      show({ is: "press", isLooking: true, ...(problem && { problem }) }, signal);
      try {
        let connection = await phone.find(signal);
        // He may fall asleep while somebody still looks for the password.
        let gone = new AbortController();
        void connection.gone.then(() => gone.abort(new Trouble("lost")));
        // Whoever stops means it. He only keeps what he got once it's complete, so without a connection he stays as he was.
        let close = () => connection.close();
        signal.addEventListener("abort", close, { once: true });
        try {
          return await setUp(connection, round, AbortSignal.any([signal, gone.signal]));
        } finally {
          signal.removeEventListener("abort", close);
          close();
        }
      } catch (error) {
        signal.throwIfAborted();
        problem = problemOf(error);
      }
      // One tap is good for three connections. And whoever has picked a wrong picture has to begin again.
      if (round.isOpen() && problem === "lost") continue;
      show({ is: "press", isLooking: false, problem }, signal);
      await wants("again", signal);
      round = startRound();
      problem = undefined;
    }
  }

  async function check(id: PhoneBoopler["id"], signal: AbortSignal) {
    let target = kept.booplers.find((one) => one.id === id);
    if (!target) return;
    let round = startRound();
    let problem: PressProblem | undefined;
    let mayBeAwake = isStillAwake(target.id);
    for (;;) {
      show(
        {
          is: "press",
          for: "check",
          room: target.room,
          isLooking: true,
          ...(mayBeAwake && { mayBeAwake: true }),
          ...(problem && { problem }),
        },
        signal,
      );
      let startedAt = Date.now();
      let attempt = new AbortController();
      let exitSetup = false;
      // While reopening the picker for a possibly-awake Boopler, allow switching straight to the safe exit guide.
      if (mayBeAwake) {
        waiting = (action) => {
          if (action.do !== "exit-setup") return false;
          waiting = undefined;
          exitSetup = true;
          attempt.abort(new Error("exit-setup"));
          return true;
        };
      }
      try {
        let connection = await phone.find(AbortSignal.any([signal, attempt.signal]));
        waiting = undefined;
        // He answered in setup mode, so a second hold within 3 minutes would factory-reset him.
        mayBeAwake = true;
        markAwake(target.id);
        let gone = new AbortController();
        void connection.gone.then(() => gone.abort(new Trouble("lost")));
        let close = () => connection.close();
        signal.addEventListener("abort", close, { once: true });
        try {
          return await checkOne(connection, round, target, AbortSignal.any([signal, gone.signal]));
        } finally {
          signal.removeEventListener("abort", close);
          close();
        }
      } catch (error) {
        waiting = undefined;
        if (signal.aborted) {
          if (mayBeAwake || Date.now() - startedAt >= 2_000) markAwake(target.id);
          throw signal.reason;
        }
        if (!exitSetup) {
          problem = problemOf(error);
          // After dismissing the picker or any retryable error, the Boopler may already be awake in
          // 3-minute setup mode where holding again would erase all settings and notes.
          mayBeAwake = true;
          markAwake(target.id);
          if (unreachableProblems.has(problem)) unreachable.add(target.id);
        }
      }
      if (!exitSetup) {
        if (round.isOpen() && problem === "lost") continue;
        show(
          {
            is: "press",
            for: "check",
            room: target.room,
            isLooking: false,
            mayBeAwake: true,
            problem,
          },
          signal,
        );
        let next = await wantsOne(["again", "exit-setup"], signal);
        if (next.do === "again") {
          round = startRound();
          problem = undefined;
          continue;
        }
      }
      // Safe exit guide: a brief single tap turns the ring dark without erasing anything before any fresh hold.
      show({ is: "sleep", room: target.room }, signal);
      await wants("again", signal);
      awakeUntil.delete(target.id);
      mayBeAwake = false;
      round = startRound();
      problem = undefined;
    }
  }

  function stop() {
    running?.abort(new Error("stopped"));
    running = undefined;
    waiting = undefined;
    step = null;
    onChange(state());
  }

  function run(job: (signal: AbortSignal) => Promise<void>) {
    stop();
    let mine = new AbortController();
    running = mine;
    void job(mine.signal)
      .catch((error: unknown) => {
        if (!mine.signal.aborted) console.error(error);
      })
      .finally(() => {
        if (running === mine) stop();
      });
    return true;
  }

  return {
    state,
    /** False if that isn't possible right now. */
    act(action: PhoneAction) {
      if (action.do === "stop") {
        stop();
        return true;
      }
      if (action.do === "add") return run(add);
      if (action.do === "check") {
        if (!kept.booplers.some((one) => one.id === action.id)) return false;
        return run((signal) => check(action.id, signal));
      }
      return waiting?.(action) ?? false;
    },
  };
}
export type PhoneProgram = Awaited<ReturnType<typeof openPhoneProgram>>;
