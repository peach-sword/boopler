/**
 * How careful he is before he does something that's hard to undo, in order from most to least.
 * "careful" is what he does at first. Each later level only leaves out checks that exist already.
 *
 * The browser loads this file, too, so it holds only types, short lists, and the table.
 */
export const howCareful = ["careful", "relaxed", "without-asking"] as const;
export type HowCareful = (typeof howCareful)[number];

/** Read on each call, so a change under Settings counts at once. */
export type ReadHowCareful = () => HowCareful;

/** Whether a value from a file or a page is one of the three levels. */
export const isHowCareful = (value: unknown): value is HowCareful =>
  howCareful.some((one) => one === value);

/**
 * The first level at which he does each kind of thing without its extra check.
 * Ovens, hobs, microwaves, and water heaters aren't here: he only looks at them, at every level.
 * What somebody has set for a single thing still counts more than the level.
 */
export const freeFrom = {
  /** Doors, gates, and locks (Home Assistant, Shelly, and with a code) after a clear order that names the door. */
  doors: "relaxed",
  /** Doors, gates, and locks also without naming the door, such as "open everything". Direction still counts. */
  unnamedDoors: "without-asking",
  /** Scenes and scripts in Home Assistant, also with a door or when nobody can look into them. */
  scripts: "relaxed",
  /** Freezer, router, heating, and "Keller" also off with "turn everything off". */
  staysOn: "without-asking",
  /** Plugs, wall switches, and blinds of a Shelly, and blinds with a code, on without allowing each one. */
  delicate: "relaxed",
  /** Washing machine, dryer, and dishwasher without asking "Shall I?". */
  machines: "relaxed",
  /** Deleting an appointment, or changing one with guests, without asking "Shall I?". */
  appointments: "relaxed",
  /** Sending a message without asking "Shall I?". */
  messages: "without-asking",
} as const satisfies Record<string, HowCareful>;

export type Guarded = keyof typeof freeFrom;

/** Whether he skips the check for `what` at `level`. An unknown level counts as "careful". */
export const isFree = (level: HowCareful, what: Guarded): boolean =>
  howCareful.indexOf(level) >= howCareful.indexOf(freeFrom[what]);
