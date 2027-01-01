import type { Press } from "../press.ts";

// What the software's page shows while somebody adds a Boopler. A browser loads this file, too, so it
// imports only types.

export type Adding =
  // Nobody is there yet. The page asks for the press right away, because he sleeps until somebody
  // presses him, and only then can he be found.
  | { readonly step: "looking"; readonly problem?: AddingProblem }
  // These are awake, but nobody has pressed them for this. The one that gets pressed is added, so
  // nobody has to pick one from a list.
  | {
      readonly step: "found";
      readonly found: readonly Found[];
      readonly problem?: AddingProblem;
    }
  // He was pressed. He gets his secret and connects with it for the first time.
  | { readonly step: "connecting" }
  // He's in the list now. What's left is his room and his color.
  | {
      readonly step: "connected";
      readonly id: string;
      // How many more are awake and could be pressed next.
      readonly waiting: number;
    }
  // Somebody else's may have got in between, so the page asks which picture looks like him. The one with this ID lights up
  // one to four quarters of his ring. How many isn't in here, because the page must not give it away.
  | { readonly step: "which"; readonly id: string }
  // Somebody pressed a new one before they opened "Add a Boopler". The page asks whether he's theirs.
  // start() means yes, stop() means no.
  | { readonly step: "asking"; readonly one: Found };

// How much of his ring he lights up.
export type Quarters = 1 | 2 | 3 | 4;

// What he shows for a moment while he's off: his color for listening, the one for thinking, or only a part of his ring.
export type Show = true | "thinking" | Quarters;

export type Found = {
  // Counts only for as long as he waits here.
  readonly id: string;
  // The end of the number on his back, which tells him apart from the one beside him.
  readonly label: string;
};

// None of these ends the search. The next press simply tries again.
export type AddingProblem =
  // Nobody answered for a while. Perhaps he's empty, or in another Wi-Fi.
  | "nobody"
  // He was gone in the middle of it.
  | "lost"
  // He still belongs to another computer.
  | "taken"
  // Another computer in the same network adds one at the same moment, so he can't know which one is meant.
  | "rival";

// What every Boopler is told by the software, because he has no screen of his own.
export type DeviceSettings = {
  readonly name: string;
  // What his ring shows while he listens and answers, such as #129c6e.
  readonly color: string;
  // What it shows while he connects or thinks. Peach if nobody has chosen one.
  readonly thinkingColor?: string;
  // He goes off by himself once nobody has talked to him for this long.
  readonly offAfterSeconds: number;
  // How much quieter he gets as soon as somebody talks over him. 0 means not at all.
  readonly quieterDb: number;
  // The presses that somebody has put something on. He doesn't hear what. Missing from an older program.
  readonly shortcuts?: readonly Press[];
};

// What he tells about himself. Everything is missing until he has said it.
export type DeviceStatus = {
  // From 0 to 100. He leaves it out while he charges, because it would be too high, and if he can't measure it.
  readonly battery?: number;
  readonly isCharging?: boolean;
  readonly firmware?: string;
};
