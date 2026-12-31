import type { MonotonicClock } from "../clock.ts";
import {
  createNewcomer,
  type Home,
  type NearbyProgram,
  type Newcomer,
  type NewcomerDeps,
  type NewcomerView,
} from "./newcomer.ts";
import type { DeviceSettings } from "./steps.ts";

// Where a Boopler belongs. He's new, or he has a home. What he does in a conversation is in
// ../v3-client.ts. This part only says whom he calls, and what a press means while he's new.

export type ResidentStore<Address> = {
  readonly load: () => Promise<Home<Address> | undefined>;
  readonly save: (home: Home<Address>) => Promise<void>;
  readonly clear: () => Promise<void>;
  // What the program has told him, for the time without a connection.
  readonly loadSettings: () => Promise<Partial<DeviceSettings>>;
  readonly saveSettings: (settings: Partial<DeviceSettings>) => Promise<void>;
};

export type ResidentView = {
  readonly hasHome: boolean;
  // Only while he has none.
  readonly newcomer: NewcomerView;
  readonly settings: Partial<DeviceSettings>;
};

export type ResidentDeps<Address> = Pick<
  NewcomerDeps<Address>,
  "clock" | "number" | "model" | "connect"
> & {
  readonly clock: MonotonicClock;
  readonly store: ResidentStore<Address>;
  readonly onView: (view: ResidentView) => void;
  // He just got a home. Now he has to connect with his secret, or the program forgets him again.
  readonly onHome: () => void;
  // Tells his program that he's gone: DELETE v3PairingPath with his secret. It may fail.
  readonly leave: (home: Home<Address>, address: Address) => Promise<unknown>;
};

// For how long he tells the other programs that he belongs to somebody, once his own doesn't answer.
const takenMs = 60_000;
const quiet: NewcomerView = { isPressed: false, programs: 0 };

export const createResident = <Address>(deps: ResidentDeps<Address>) => {
  let home: Home<Address> | undefined;
  let settings: Partial<DeviceSettings> = {};
  let near: readonly NearbyProgram<Address>[] = [];
  let newcomer: Newcomer<Address> | undefined;
  let cancelTaken: (() => void) | undefined;
  let view = quiet;

  const show = () => deps.onView({ hasHome: home !== undefined, newcomer: view, settings });

  const stopLooking = () => {
    cancelTaken?.();
    newcomer?.close();
    newcomer = undefined;
    view = quiet;
  };

  const look = (isTaken: boolean) => {
    stopLooking();
    const { clock, number, model, connect } = deps;
    newcomer = createNewcomer<Address>({
      clock,
      number,
      model,
      connect,
      isTaken,
      keep: async (next) => {
        await deps.store.save(next);
        home = next;
      },
      onKept: () => {
        newcomer = undefined;
        view = quiet;
        show();
        deps.onHome();
      },
      onView: (next) => {
        view = next;
        show();
      },
    });
    newcomer.found(
      near.filter(({ program }) => program === undefined || program !== home?.program),
    );
  };

  const forget = async () => {
    await deps.store.clear();
    home = undefined;
    settings = {};
    await deps.store.saveSettings(settings).catch(() => undefined);
    look(false);
    show();
  };

  // Where his program is now. More than one may call itself that, but only the right one has the certificate. So he begins with the place that
  // worked last, and whenever nobody answers there, the next one gets its turn. If the network shows none, he only knows that last place.
  let turn = 0;
  const address = () => {
    if (!home) return undefined;
    const last = JSON.stringify(home.address);
    const all = near
      .filter(({ program }) => program === home?.program)
      .map((program) => program.address);
    const places = [
      ...all.filter((place) => JSON.stringify(place) === last),
      ...all.filter((place) => JSON.stringify(place) !== last),
    ];
    return places[turn % places.length] ?? home.address;
  };

  return {
    load: async () => {
      home = await deps.store.load();
      settings = await deps.store.loadSettings().catch(() => ({}));
      show();
    },
    home: () => home,
    address,
    settings: () => settings,
    found: (programs: readonly NearbyProgram<Address>[]) => {
      near = programs;
      newcomer?.found(
        near.filter(({ program }) => program === undefined || program !== home?.program),
      );
    },
    // A press while he's new. With a home, a press opens a conversation instead.
    press: () => newcomer?.press(),
    // His program repeats them, for example while somebody looks for the one that glows. The memory of a real one wears out, so he only saves what's
    // new.
    learn: (next: Partial<DeviceSettings>) => {
      const before = JSON.stringify(settings);
      settings = { ...settings, ...next };
      if (JSON.stringify(settings) === before) return;
      void deps.store.saveSettings(settings).catch(() => undefined);
      show();
    },
    // His program answered. Its place is worth remembering for the next time.
    arrived: (place: Address) => {
      turn = 0;
      stopLooking();
      if (!home || JSON.stringify(home.address) === JSON.stringify(place)) return;
      home = { ...home, address: place };
      void deps.store.save(home).catch(() => undefined);
    },
    // His program doesn't answer. If another one does, somebody may be trying to add him there.
    missing: () => {
      turn += 1;
      if (!home || newcomer) return;
      look(true);
      cancelTaken = deps.clock.schedule(takenMs, stopLooking);
    },
    // His own program says that it doesn't know him any more. With isPressed, the press that told him
    // counts for the next home.
    forget: async (isPressed: boolean) => {
      await forget();
      if (isPressed) newcomer?.press();
    },
    // Somebody has made him new with his button, or has removed him in the program. Then he forgets everything, and a real one the Wi-Fi as well. He's
    // new at once, and his program hears it if it's there.
    reset: async () => {
      const left = home;
      const place = address();
      await forget();
      if (left && place) await deps.leave(left, place).catch(() => undefined);
    },
    // He sleeps, such as an app that somebody has left. A new one begins to look only when he's awake, because he gives every program one second
    // from there on to answer.
    sleep: stopLooking,
    wake: () => {
      if (!home && !newcomer) look(false);
    },
  };
};

export type Resident<Address> = ReturnType<typeof createResident<Address>>;
