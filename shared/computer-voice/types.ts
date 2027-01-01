import type { SpokenLanguage } from "../v3-words.ts";

// What a conversation needs from this computer when its AI only knows text: ears and a mouth. Whoever uses them doesn't know which models
// do the work, or where they run.

export type Pause = {
  /** Everything that was said since somebody began. Empty after a cough or a door. */
  readonly text: string;
  /** From 0 to 1: how much it sounds as if they were done, and not only thinking. */
  readonly done: number;
  /** When the last sound of it came in, on the clock of `performance.now()`. */
  readonly endedAt: number;
};

/** What the ears tell. All of it is about what somebody says right now. */
export type Heard = {
  /** Somebody makes a sound that could be speech, also when they go on after a pause. */
  readonly began: () => void;
  /** The words so far, all of them: while he answers, and after a quiet time. The last ones can still change. */
  readonly words: (text: string) => void;
  /** It's quiet for a moment. Nobody knows yet whether they go on. */
  readonly paused: (pause: Pause) => void;
  /** They can't hear any more. */
  readonly failed: () => void;
};

export type Listener = {
  /** 20 or 40 ms from the microphone, mono and 16 kHz. */
  readonly push: (pcm16: Uint8Array) => void;
  /** Whether an answer is on its way or he's speaking. Then words have to be there at once, because somebody may go on or interrupt him. */
  readonly answers: (on: boolean) => void;
  /** Whatever comes from now on is something new. */
  readonly next: () => void;
  /** Until now, it was only himself. */
  readonly skip: () => void;
  readonly close: () => void;
};

export type Ears = {
  /** Gets the models into memory. Costs nothing if they're there already. */
  readonly warm: () => Promise<void>;
  readonly listen: (heard: Heard) => Listener;
  readonly close: () => Promise<void>;
};

export type Sentence = {
  readonly text: string;
  readonly language: SpokenLanguage;
  /** One of the voices that the mouth has. Without it, it's the first one. */
  readonly voice?: string | undefined;
  readonly signal: AbortSignal;
};

export type Mouth = {
  readonly warm: () => Promise<void>;
  /** One sentence, in pieces of 16 kHz sound, each one as soon as it's there. Ends early when `signal` aborts. */
  readonly say: (sentence: Sentence) => AsyncIterable<Int16Array>;
  readonly close: () => Promise<void>;
};
