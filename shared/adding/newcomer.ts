import type { MonotonicClock } from "../clock.ts";
import { addingLimits, parseProgramMessage, type NewcomerMessage } from "./messages.ts";

// The Boopler's half of protocol/puck-protocol-v3.md, section 15, for as long as he belongs to nobody.
// The phone app and the stand-in on the desktop use it. It has no screen, no network and no storage of
// its own, and imports nothing from Bun or Node.

// A program that answers in the network. Where it is means something only to whoever connects.
export type NearbyProgram<Address> = {
  readonly key: string;
  readonly address: Address;
  // As it announces itself. He believes it only once the certificate agrees.
  readonly program?: string;
};

// What he keeps of the program that he belongs to: whose certificates he trusts from now on, and his
// own secret.
export type Home<Address> = {
  readonly program: string;
  readonly ca: string;
  readonly credential: string;
  readonly address: Address;
};

export type NewcomerSocket = {
  readonly send: (message: string) => void;
  readonly close: (code: number, reason: string) => void;
};

export type NewcomerSocketEvents = {
  readonly open: () => void;
  readonly message: (message: string) => void;
  readonly closed: (reason?: string) => void;
};

export type NewcomerProblem =
  // Pressed, but no program answered in the network.
  | "no-program"
  // Two programs add one at the same moment. Both say so, and he waits until one of them stops.
  | "rival"
  // Somebody said in the software that he isn't theirs.
  | "declined"
  // Nobody has clicked in the software in time.
  | "expired"
  // He couldn't keep his secret, so he has to be pressed again.
  | "not-kept";

export type NewcomerView = {
  // He looks for his home from a press until it's clear how that ends. His ring shows it in peach.
  readonly isPressed: boolean;
  // How many programs answer.
  readonly programs: number;
  readonly problem?: NewcomerProblem;
};

export type NewcomerDeps<Address> = {
  readonly clock: MonotonicClock;
  readonly number: string;
  readonly model: string;
  // He belongs to another program that he can't reach, and only says so. A press changes nothing then.
  readonly isTaken?: boolean;
  // Encrypted, but without checking whose certificate it is: he doesn't know any yet.
  readonly connect: (address: Address, events: NewcomerSocketEvents) => NewcomerSocket;
  // Keeps all of it or nothing.
  readonly keep: (home: Home<Address>) => Promise<void>;
  // He has a home now, and all of his connections from here are closed.
  readonly onKept: () => void;
  readonly onView: (view: NewcomerView) => void;
};

export const newcomerLimits = {
  // He knows a program's answer only once every program had the time to answer.
  settleMs: 1_000,
  noProgramMs: 6_000,
  programs: 4,
  retryMs: 2_000,
  retryMaxMs: 30_000,
} as const;

type Link<Address> = {
  near: NearbyProgram<Address>;
  socket?: NewcomerSocket;
  // Set once the program has answered.
  program?: string;
  isAdding: boolean;
  isRival: boolean;
  // The press that this program knows of.
  told?: number;
  // The press that its person has said no to.
  declined?: number;
  retryMs: number;
  cancelRetry?: () => void;
};

export const createNewcomer = <Address>(deps: NewcomerDeps<Address>) => {
  const { clock } = deps;
  const links = new Map<string, Link<Address>>();
  const startedAt = clock.now();
  let pressedAt: number | undefined;
  // The one program that may take him in for this press.
  let chosen: Link<Address> | undefined;
  let problem: NewcomerProblem | undefined;
  let isKeeping = false;
  let isOver = false;
  let shown = "";
  let cancelSettle: (() => void) | undefined;
  let cancelPress: (() => void) | undefined;
  let cancelNoProgram: (() => void) | undefined;

  const ready = () => [...links.values()].filter(({ program }) => program !== undefined);

  const show = () => {
    if (isOver) return;
    const view: NewcomerView = {
      isPressed: pressedAt !== undefined || isKeeping,
      programs: ready().length,
      ...(problem ? { problem } : {}),
    };
    const next = JSON.stringify(view);
    if (next === shown) return;
    shown = next;
    deps.onView(view);
  };

  const forgetPress = (why?: NewcomerProblem) => {
    cancelPress?.();
    cancelNoProgram?.();
    cancelSettle?.();
    pressedAt = undefined;
    chosen = undefined;
    problem = why;
    show();
  };

  const tell = (link: Link<Address>, message: NewcomerMessage) => {
    try {
      link.socket?.send(JSON.stringify(message));
    } catch {
      // Its end is on the way.
    }
  };

  // Whom he tells about the press. With one program that adds it's clear. With none, every program may
  // ask its person. With two, telling either would be a guess.
  const decide = () => {
    if (isOver || isKeeping) return;
    const all = ready();
    const adding = all.filter(({ isAdding }) => isAdding);
    for (const link of all) {
      const isRival = adding.length > 1 && link.isAdding;
      if (link.isRival === isRival) continue;
      link.isRival = isRival;
      tell(link, { type: "add.rival", rival: isRival });
    }
    problem = adding.length > 1 ? "rival" : problem === "rival" ? undefined : problem;
    // It stays the one while it's adding, also when another program begins after it.
    if (!chosen?.isAdding) chosen = adding.length === 1 ? adding[0] : undefined;
    if (pressedAt === undefined || adding.length > 1 || deps.isTaken) return show();
    const settlesIn = startedAt + newcomerLimits.settleMs - clock.now();
    if (settlesIn > 0) {
      cancelSettle?.();
      cancelSettle = clock.schedule(settlesIn, decide);
      return show();
    }
    if (all.length > 0) {
      cancelNoProgram?.();
      problem = undefined;
    }
    for (const link of adding.length === 1 ? adding : all) {
      if (link.told === pressedAt) continue;
      link.told = pressedAt;
      tell(link, { type: "add.press" });
    }
    show();
  };

  const drop = (link: Link<Address>, reason: string) => {
    link.cancelRetry?.();
    const { socket } = link;
    delete link.socket;
    delete link.program;
    link.isAdding = false;
    link.isRival = false;
    socket?.close(1000, reason);
  };

  const dropForNow = (link: Link<Address>, reason: string) => {
    drop(link, reason);
    link.cancelRetry = clock.schedule(link.retryMs, () => open(link));
    link.retryMs = Math.min(link.retryMs * 2, newcomerLimits.retryMaxMs);
  };

  const finish = (reason: string) => {
    isOver = true;
    cancelPress?.();
    cancelNoProgram?.();
    cancelSettle?.();
    for (const link of links.values()) drop(link, reason);
    links.clear();
  };

  const keep = async (link: Link<Address>, credential: string, ca: string) => {
    isKeeping = true;
    show();
    try {
      await deps.keep({ program: link.program!, credential, ca, address: link.near.address });
    } catch {
      isKeeping = false;
      drop(link, "not-kept");
      open(link);
      return forgetPress("not-kept");
    }
    drop(link, "kept");
    finish("elsewhere");
    deps.onKept();
  };

  const receive = (link: Link<Address>, raw: string) => {
    const message = parseProgramMessage(raw);
    if (!message || isKeeping) return;
    if (message.type === "add.key") {
      const counts = pressedAt !== undefined && clock.now() - pressedAt < addingLimits.pressMs;
      if (counts && link === chosen && link.told === pressedAt)
        return void keep(link, message.credential, message.ca);
      // It hears at once that he didn't take it.
      dropForNow(link, "not-kept");
      delete link.told;
      return decide();
    }
    if (message.type === "add.ready") {
      link.program = message.program;
      link.retryMs = newcomerLimits.retryMs;
    }
    link.isAdding = message.adding;
    decide();
  };

  const open = (link: Link<Address>) => {
    if (isOver || link.socket) return;
    const lost = (reason?: string) => {
      if (link.socket !== socket) return;
      dropForNow(link, "closed");
      if (reason === "declined" && pressedAt !== undefined && link.told === pressedAt) {
        link.declined = pressedAt;
        // Somebody at another computer may still say yes.
        const isAskedElsewhere = ready().some(
          ({ told, declined }) => told === pressedAt && declined !== pressedAt,
        );
        return isAskedElsewhere ? decide() : forgetPress("declined");
      }
      delete link.told;
      decide();
    };
    let socket: NewcomerSocket | undefined;
    try {
      socket = deps.connect(link.near.address, {
        open: () =>
          tell(link, {
            type: "add.hello",
            protocolVersion: 3,
            number: deps.number,
            model: deps.model,
            ...(deps.isTaken ? { taken: true } : {}),
          }),
        message: (raw) => {
          if (link.socket === socket) receive(link, raw);
        },
        closed: lost,
      });
      link.socket = socket;
    } catch {
      lost();
    }
  };

  return {
    // Every program that answers in the network right now.
    found: (programs: readonly NearbyProgram<Address>[]) => {
      if (isOver) return;
      const keys = new Set(programs.map(({ key }) => key));
      for (const [key, link] of links) {
        // A program that's connected is there, whatever the network says about it.
        if (keys.has(key) || link.program !== undefined) continue;
        drop(link, "gone");
        links.delete(key);
      }
      for (const near of programs) {
        const known = links.get(near.key);
        if (known) known.near = near;
        if (known || links.size >= newcomerLimits.programs) continue;
        const link: Link<Address> = {
          near,
          isAdding: false,
          isRival: false,
          retryMs: newcomerLimits.retryMs,
        };
        links.set(near.key, link);
        open(link);
      }
      decide();
    },
    press: () => {
      if (isOver || isKeeping || deps.isTaken) return;
      forgetPress();
      pressedAt = clock.now();
      cancelPress = clock.schedule(addingLimits.pressMs, () => forgetPress("expired"));
      cancelNoProgram = clock.schedule(newcomerLimits.noProgramMs, () => {
        problem ??= "no-program";
        show();
      });
      decide();
    },
    close: () => finish("closed"),
  };
};

export type Newcomer<Address> = ReturnType<typeof createNewcomer<Address>>;
