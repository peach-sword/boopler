import type { PressProblem } from "./state.ts";

/** Why it doesn't go on with this one. The native app throws it, too, so this file imports nothing else. */
export class Trouble extends Error {
  constructor(readonly problem: PressProblem) {
    super(problem);
  }
}
