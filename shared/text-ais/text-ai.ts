import type { ToolDefinition } from "../tool-hub.ts";

// What a conversation needs from an AI that only knows text, such as ChatGPT with somebody's plan, Claude, Mistral, or one
// that runs on this computer. Whoever hears and speaks doesn't know which one it is.

/** Something that the AI can have done. Its effect is "read" if it only looks something up, but the AI never sees that. */
export type TextTool = Pick<ToolDefinition, "name" | "description" | "parameters"> &
  Partial<Pick<ToolDefinition, "effect">>;

/** The AI wants a tool. */
export type TextCall = {
  readonly id: string;
  readonly name: string;
  readonly args: Readonly<Record<string, unknown>>;
};

export type TextMessage =
  /** "developer" is what we tell the AI ourselves in between, such as what time it is. */
  | { readonly role: "developer" | "user" | "assistant"; readonly text: string }
  /** What a tool did for an earlier answer. The call is the one that `call` got, with the same id. */
  | ({ readonly role: "tool"; readonly result: string } & WantsYes & TextCall);

/** The tool hasn't done anything yet. First, somebody has to say yes. */
type WantsYes = { readonly wantsYes?: boolean | undefined };

/** The same in every conversation, letter by letter, so an AI has to read it only once. */
export type TextBeginning = {
  readonly instructions: string;
  readonly tools: readonly TextTool[];
};

export type TextQuestion = {
  /** Everything so far, with the newest one last. Messages only come at the end, and the older ones stay as they were. */
  readonly messages: readonly TextMessage[];
  /**
   * They only differ from the ones at the beginning if a service has something new, or somebody has connected one meanwhile. Whoever
   * asks an AI reads them again before each step of an answer, because a tool can bring new ones.
   */
  readonly tools: readonly TextTool[];
  /**
   * One after the other, and never two at once. It can take as long as it wants. Its signal also aborts when the conversation ends, so
   * nothing changes in the home any more once nobody wants it.
   */
  readonly call: (
    call: TextCall,
    signal: AbortSignal,
  ) => Promise<{ readonly text: string; readonly success: boolean } & WantsYes>;
  /** Somebody goes on talking, or interrupts him. */
  readonly signal: AbortSignal;
};

export type TextConversation = {
  /** The AI can answer. Rejects with a ConversationError. Nobody has to wait for it before a question. */
  readonly ready: Promise<void>;
  /**
   * The answer in pieces, each one as soon as it's there. What comes before a tool call is whole by the time `call` runs. An answer
   * can have no words at all, such as after a goodbye.
   *
   * As soon as `signal` aborts, it throws the signal's reason, as `fetch` does, and the AI really stops. Nothing stays behind, so the
   * same question can come again right away with more words. Anything that goes wrong is a ConversationError.
   */
  readonly ask: (question: TextQuestion) => AsyncIterable<string>;
  readonly close: () => Promise<void>;
};

export type TextAi = {
  /** Then it gets shorter instructions. With the long ones, a small AI talks instead of doing something. */
  readonly isSmall?: boolean | undefined;
  /**
   * Long before somebody presses him, and again whenever one of them changes. An AI on this computer reads them ahead of time,
   * because that can take it longer than the answer. All the others do nothing.
   */
  readonly prepare: (beginning: TextBeginning) => void;
  /** Somebody has pressed him, and hasn't said anything yet. `messages` is what he remembers. */
  readonly open: (
    start: TextBeginning & { readonly messages: readonly TextMessage[] },
  ) => TextConversation;
  /** The program ends, or somebody has picked another AI. */
  readonly close: () => Promise<void>;
};
