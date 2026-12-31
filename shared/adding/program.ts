import { createHash, randomInt, timingSafeEqual, X509Certificate } from "node:crypto";

import { hostClock, type MonotonicClock } from "../clock.ts";
import { credentialDigest, newCredential } from "../pairing.ts";
import { quietLog, type V2Log } from "../v2-diagnostics.ts";
import {
  addingLimits,
  parseNewcomerMessage,
  type NewcomerMessage,
  type ProgramMessage,
} from "./messages.ts";
import type { Adding, AddingProblem, Quarters } from "./steps.ts";

// The program's half of protocol/puck-protocol-v3.md, section 15. Two things have to come together, in
// any order: a click in the software and a press on the Boopler. Then he gets a secret, and he only
// goes into the list once he has come back with it over a connection that he has checked.

// How the program is called in the network. It comes from the certificate that every Boopler keeps, so
// it stays the same for as long as they know it.
export const programIdOf = (ca: string) =>
  createHash("sha256").update(new X509Certificate(ca).raw).digest("hex").slice(0, 16);

export type Newcomer = {
  // His own number, the same for ever. It's printed on his back, so it proves nothing, and whoever comes with it
  // never takes the place of one that's still in the list.
  readonly number: string;
  readonly model: string;
  readonly credentialSha256: string;
};

export type AddingOptions = {
  // The certificate authority that his program's certificates come from, as PEM.
  readonly ca: string;
  // Puts him into the list of paired devices. Resolves with his ID, and fails if the list can't be saved.
  readonly add: (newcomer: Newcomer) => Promise<string>;
  // Takes one off the list again who isn't the one in the person's hand. Without it, nobody is asked how he looks.
  readonly remove?: (id: string) => Promise<unknown>;
  readonly onChange: (adding: Adding | undefined) => void;
  readonly log?: V2Log;
  readonly clock?: MonotonicClock;
};

export type GuestTransport = {
  readonly json: (message: ProgramMessage) => void;
  readonly close: (code: number, reason: string) => void;
  // Asks him right now whether he's still there. Without an answer, nothing happens.
  readonly ask: (answered: () => void) => void;
};

type Hello = Extract<NewcomerMessage, { readonly type: "add.hello" }>;

type Guest = {
  readonly key: number;
  readonly transport: GuestTransport;
  hello?: Hello;
  pressedAt?: number;
  isRival: boolean;
  // Another one came with the same number. He doesn't count until he has answered.
  isDoubted: boolean;
  cancelTimer: () => void;
};

type Giving = {
  readonly guest: Guest;
  readonly hello: Hello;
  readonly digest: string;
  claiming?: Promise<boolean> | undefined;
  cancelTimer: () => void;
};

// The one that was added last, for as long as the page asks about him.
type Added = {
  readonly id: string;
  readonly number: string;
  // How much of his ring he lights up when the page asks which one looks like him.
  readonly quarters: Quarters;
  // His person has picked him or his room. Then he belongs here for good, and the page never asks again how he looks. Until then, another
  // press still counts, however late it comes.
  isDecided: boolean;
};

const nothing = () => undefined;

const matches = (digest: string, authorization: string | null) =>
  authorization?.startsWith("Bearer ") === true &&
  timingSafeEqual(
    Buffer.from(digest, "hex"),
    Buffer.from(credentialDigest(authorization.slice("Bearer ".length)), "hex"),
  );

export const createAdding = ({
  ca,
  add,
  remove,
  onChange,
  log = quietLog,
  clock = hostClock,
}: AddingOptions) => {
  const program = programIdOf(ca);
  const guests = new Set<Guest>();
  let guestCount = 0;
  // Whoever is pressed now gets his secret.
  let isAdding = false;
  // What the others are told. It goes on while the page asks about the one that was added, so the next press comes
  // here and nowhere else.
  let isOpen = false;
  let giving: Giving | undefined;
  let added: Added | undefined;
  // Somebody else may be in the game. From then on until the end of the adding, each one has to look right.
  let isOdd = false;
  // Nobody has said that he's the right one, so he's being taken off the list right now.
  let leaving: string | undefined;
  let problem: AddingProblem | undefined;
  let cancelOpen = nothing as () => void;
  let cancelNobody = nothing as () => void;
  let cancelWaiting = nothing as () => void;
  let cancelAsking = nothing as () => void;
  let shown = "";

  const waiting = () =>
    [...guests].filter(({ hello, isDoubted }) => hello && !hello.taken && !isDoubted);

  const isPressed = ({ pressedAt = -Infinity }: Guest) =>
    clock.now() - pressedAt < addingLimits.pressMs;
  // Those that were pressed, as long as that still counts, in the order of their presses.
  const pressed = () =>
    waiting()
      .filter(isPressed)
      .toSorted((a, b) => a.pressedAt! - b.pressedAt!);

  // While one is added: another one was pressed as well, or has the same number, or hears another computer that
  // adds one, too.
  const isCrowded = () => {
    const number = giving?.hello.number ?? added?.number;
    return (
      number !== undefined &&
      waiting().some(
        (guest) =>
          guest !== giving?.guest &&
          (isPressed(guest) || guest.isRival || guest.hello!.number === number),
      )
    );
  };

  const foundOf = ({ key, hello }: Guest) => ({ id: String(key), label: hello!.number.slice(-4) });

  const state = (): Adding | undefined => {
    if (giving) return { step: "connecting" };
    if (added && isOdd && remove && !added.isDecided) return { step: "which", id: added.id };
    if (added) return { step: "connected", id: added.id, waiting: waiting().length };
    if (isAdding) {
      const found = waiting();
      const isTaken = found.length === 0 && [...guests].some(({ hello }) => hello?.taken);
      const why = found.some(({ isRival }) => isRival) ? "rival" : isTaken ? "taken" : problem;
      return {
        ...(found.length > 0
          ? { step: "found" as const, found: found.map(foundOf) }
          : { step: "looking" as const }),
        ...(why ? { problem: why } : {}),
      };
    }
    const one = pressed().at(-1);
    return one && { step: "asking", one: foundOf(one) };
  };

  const changed = () => {
    cancelAsking();
    isOdd ||= isCrowded();
    const adding = state();
    // Once nobody has answered the question in time, it goes away by itself.
    if (adding?.step === "asking")
      cancelAsking = clock.schedule(
        pressed().at(-1)!.pressedAt! + addingLimits.pressMs - clock.now(),
        changed,
      );
    const next = JSON.stringify(adding) ?? "";
    if (next === shown) return;
    shown = next;
    onChange(adding);
  };

  const watchNobody = () => {
    cancelNobody();
    if (!isAdding || waiting().length > 0) return;
    cancelNobody = clock.schedule(addingLimits.nobodyMs, () => {
      problem ??= "nobody";
      changed();
    });
  };

  const setOpen = (next: boolean) => {
    cancelOpen();
    if (isOpen === next) return;
    isOpen = next;
    for (const { hello, transport } of guests)
      if (hello) transport.json({ type: "add.state", adding: isOpen });
  };

  const lose = (mine: Giving) => {
    if (giving !== mine) return;
    mine.cancelTimer();
    giving = undefined;
    log("add-lost", {});
    // Another one may have been pressed in the meantime. This one has to be pressed again.
    begin(
      pressed().find(({ hello }) => hello!.number !== mine.hello.number),
      "lost",
    );
  };

  // His connection is gone, so he should be back with his secret in a moment.
  const hurry = (mine: Giving) => {
    mine.cancelTimer();
    mine.cancelTimer = clock.schedule(addingLimits.lostMs, () => lose(mine));
  };

  const give = (guest: Guest) => {
    const credential = newCredential();
    const mine: Giving = {
      guest,
      hello: guest.hello!,
      digest: credentialDigest(credential),
      cancelTimer: clock.schedule(addingLimits.claimMs, () => lose(mine)),
    };
    giving = mine;
    problem = undefined;
    guest.pressedAt = undefined;
    log("add-key", { model: mine.hello.model });
    guest.transport.json({ type: "add.key", credential, ca });
    changed();
  };

  // Waits for a press, or goes on with one that was pressed already.
  const begin = (next?: Guest, why?: AddingProblem) => {
    added = undefined;
    problem = why;
    isAdding = true;
    setOpen(true);
    watchNobody();
    cancelWaiting();
    // While one gets his secret, it's about him. After that, it either begins anew or it's over.
    cancelWaiting = clock.schedule(addingLimits.openMs, () => {
      if (!isAdding || giving) return;
      end();
      changed();
    });
    if (next) give(next);
    else changed();
  };

  // Whoever is pressed after this needs a new click in the software.
  const end = () => {
    cancelWaiting();
    giving?.cancelTimer();
    giving = undefined;
    added = undefined;
    problem = undefined;
    isAdding = false;
    isOdd = false;
    setOpen(false);
    watchNobody();
  };

  const leave = (guest: Guest, reason: string) => {
    guest.cancelTimer();
    if (!guests.delete(guest)) return;
    const mine = giving;
    // He says "kept" once he has saved everything. Without that he probably hasn't, so the person
    // doesn't wait the whole time to hear it.
    if (mine?.guest === guest && reason !== "kept") hurry(mine);
    watchNobody();
    changed();
  };

  const dismiss = (guest: Guest, code: number, reason: string) => {
    guest.transport.close(code, reason);
    leave(guest, reason);
  };

  const greet = (guest: Guest, hello: Hello) => {
    // He may have been here before, on a connection that has died without anybody knowing it. But everybody can read
    // his number. So whoever came first with it only has to answer, and then there are two of them.
    for (const other of guests) {
      if (other.hello?.number !== hello.number) continue;
      other.isDoubted = true;
      if (giving?.guest === other) hurry(giving);
      other.transport.ask(() => {
        other.isDoubted = false;
        watchNobody();
        changed();
      });
    }
    guest.hello = hello;
    guest.cancelTimer();
    guest.cancelTimer = clock.schedule(addingLimits.waitMs, () => dismiss(guest, 1000, "expired"));
    log("add-guest", { model: hello.model, taken: hello.taken === true });
    guest.transport.json({ type: "add.ready", protocolVersion: 3, program, adding: isOpen });
    if (isAdding) problem = hello.taken ? "taken" : undefined;
    watchNobody();
    changed();
  };

  const receive = (guest: Guest, raw: string | Uint8Array) => {
    const message = typeof raw === "string" ? parseNewcomerMessage(raw) : undefined;
    const isFirst = guest.hello === undefined;
    if (message?.type === "unsupported-version") return dismiss(guest, 1008, "version-unsupported");
    if (!message || (message.type === "add.hello") !== isFirst)
      return dismiss(guest, 1008, "bad-message");
    if (message.type === "add.hello") return greet(guest, message);
    if (message.type === "add.rival") {
      guest.isRival = message.rival;
      return changed();
    }
    if (guest.hello!.taken) return;
    guest.pressedAt = clock.now();
    log("add-pressed", {});
    if (isAdding && !giving) give(guest);
    else changed();
  };

  const claimNow = async (mine: Giving) => {
    const { number, model } = mine.hello;
    const id = await add({ number, model, credentialSha256: mine.digest });
    // Saving takes a moment. If nobody waits for him any more by then, nobody would ask about him either.
    if (giving !== mine && remove) {
      await remove(id);
      return false;
    }
    log("add-done", { device: id, model });
    if (giving !== mine) return true;
    mine.cancelTimer();
    giving = undefined;
    added = {
      id,
      number,
      quarters: randomInt(1, 5) as Quarters,
      isDecided: false,
    };
    isAdding = false;
    cancelOpen = clock.schedule(addingLimits.pressMs, () => setOpen(false));
    watchNobody();
    changed();
    return true;
  };

  // The page asks which one looks like him, so he may be somebody else's.
  const isDoubtful = (id: string) =>
    id === leaving || (state()?.step === "which" && added?.id === id);

  return {
    program,
    state,
    isDoubtful,
    // Who isn't decided yet. Whoever keeps the list saves everybody but him. Nobody asks any more after a restart, so he has to be new
    // again then.
    undecided: () => leaving ?? (added && !added.isDecided ? added.id : undefined),
    // Somebody has picked his room. While the page asks how he looks, that doesn't count, because this question needs its own answer.
    placed: (id: string) => {
      if (added?.id === id && state()?.step === "connected") added.isDecided = true;
    },
    // "Add a Boopler", "Add another one", and "Yes, he's mine".
    start: () => {
      // The question who he is can't be skipped.
      if (isAdding || giving || state()?.step === "which") return;
      // Without the pictures, one that was pressed in the meantime needs a yes of his own. The click was for the one before.
      if (added && !remove && pressed().length > 0) {
        end();
        return changed();
      }
      begin(added ? pressed()[0] : pressed().at(-1));
    },
    // How much of his ring he should light up right now. The page must not say it, because it asks.
    quarters: () => (state()?.step === "which" ? added?.quarters : undefined),
    // What people see on him: one to four quarters, or 0 for none of that. If it's wrong, he's off the list again,
    // and the next one that was pressed moves up.
    looksLike: async (quarters: Quarters | 0) => {
      const step = state()?.step;
      if (!added || !remove || (step !== "which" && quarters !== 0)) return;
      if (quarters === added.quarters) {
        added.isDecided = true;
        return changed();
      }
      const { id } = added;
      isOdd = true;
      log("add-stranger", { device: id });
      await remove(id);
      if (added?.id === id) begin(pressed()[0]);
    },
    // Somebody has made him new with his button, so he isn't on the list any more. If the page still asks about him, that's over.
    // Nobody else moves up, because nobody has clicked for them.
    gone: (id: string) => {
      if (added?.id !== id) return;
      end();
      changed();
    },
    // Done, never mind, and "No, he isn't". Without an answer to the question how he looks, he's off the list, too.
    stop: async () => {
      const step = state()?.step;
      const refused = step === "asking" ? pressed().at(-1) : giving?.guest;
      const unknown = step === "which" ? added?.id : undefined;
      leaving = unknown ?? leaving;
      end();
      if (refused && guests.has(refused)) dismiss(refused, 1000, "declined");
      changed();
      if (unknown === undefined) return;
      await remove?.(unknown);
      if (leaving === unknown) leaving = undefined;
    },
    // One more Boopler on /v3/add. Undefined when too many wait already.
    join: (transport: GuestTransport) => {
      if (guests.size >= addingLimits.guests) {
        // It could be the one in the person's hand, and nobody would hear that he was pressed.
        isOdd ||= giving !== undefined || added !== undefined;
        changed();
        return undefined;
      }
      guestCount += 1;
      const guest: Guest = {
        key: guestCount,
        transport,
        isRival: false,
        isDoubted: false,
        cancelTimer: nothing,
      };
      guest.cancelTimer = clock.schedule(addingLimits.helloMs, () =>
        dismiss(guest, 1008, "hello-timeout"),
      );
      guests.add(guest);
      return {
        receive: (raw: string | Uint8Array) => {
          if (guests.has(guest)) receive(guest, raw);
        },
        left: (reason: string) => leave(guest, reason),
      };
    },
    // Whether this is the first connection with a secret that was just handed out. If so, he's in the
    // list when this resolves.
    claim: async (authorization: string | null) => {
      const mine = giving;
      if (!mine || !matches(mine.digest, authorization)) return false;
      mine.claiming ??= claimNow(mine).catch((error: unknown) => {
        mine.claiming = undefined;
        throw error;
      });
      return mine.claiming;
    },
    close: () => {
      cancelOpen();
      cancelNobody();
      cancelWaiting();
      cancelAsking();
      giving?.cancelTimer();
      for (const guest of guests) {
        guest.cancelTimer();
        guest.transport.close(1001, "shutdown");
      }
      guests.clear();
    },
  };
};

export type AddingHost = ReturnType<typeof createAdding>;
