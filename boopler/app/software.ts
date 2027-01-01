import type { Action, Answer, Language, State } from "./state.ts";

/** What the page needs from the program behind it. */
export interface Software {
  state(): State;
  do(action: Action): Promise<Answer>;
  /** Somebody opens the page with a browser in this language. */
  showsIn(language: Language): void;
  /** Somebody gives a Boopler a picture of their own. The file is as it comes, in any format. */
  takePicture(id: string, file: Uint8Array): Promise<Answer>;
  /** One of these pictures. */
  picture(name: string): Blob | undefined;
  /** This text in one of this computer's voices, as a WAV file. Undefined if it can't speak, or doesn't have that voice. */
  sayAs(
    voice: string,
    text: string,
    language: Language,
  ): Promise<Uint8Array<ArrayBuffer> | undefined>;
  /** The browser came back from the sign-in at a service, with the whole address. Tells whether it worked. */
  finishConnecting(address: string): Promise<boolean>;
  /** Calls back with whatever has changed, until the returned function is called. */
  watch(watcher: (change: Partial<State>) => void): () => void;
}
