import type { SpeechSource } from "./v3-inactivity.ts";
import type { FailureCode, MemoryState } from "./v3-protocol.ts";

// What a provider adapter reports about one open conversation. Each call is one entry of the
// companion's ordered queue. After the conversation is closing or over, every call does nothing.
export type ConversationEvents = {
  // Somebody in the room is saying something. began: with the first word of something new.
  readonly heard: (began?: boolean) => void;
  // One 20 ms frame of the provider's sound, silence included. Returns the frame's place among
  // everything this conversation will play, or 0 when the frame was left out.
  readonly audio: (pcm16: Uint8Array, source: SpeechSource) => number;
  // Somebody talks into an answer: whatever hasn't been played is thrown away.
  readonly interrupted: () => void;
  readonly work: (id: string, running: boolean) => void;
  // Somebody said goodbye.
  readonly goodbye: () => void;
  // Somebody said standalone thanks ("Danke" / "Thanks"). Quietly end after short silence if nobody goes on.
  readonly thanks?: () => void;
  readonly caption: (role: "user" | "assistant", text: string) => void;
  // The saved memory this conversation started from was cleared, so it ends.
  readonly memoryCleared: () => void;
  readonly failed: (code: FailureCode) => void;
};

export type CloseReceipt = {
  // The provider itself confirmed the end of its session.
  readonly confirmed: boolean;
  // A change may have happened, but its result isn't known.
  readonly unresolvedWork: boolean;
};

export type VoiceConversation = {
  // Resolves once the provider session is ready and hears the microphone. A rejection carries one
  // of the fixed failure codes as its code.
  readonly opened: Promise<{ readonly memory: MemoryState }>;
  // Hands over one frame at once, also when many of them waited. What waits here makes every answer that much
  // later. Resolves when the provider side can take the next one.
  readonly appendAudio: (pcm16: Uint8Array) => Promise<void>;
  // How far playback is: the place of the last frame that was really played or thrown away.
  readonly played: (place: number, cleared: boolean) => void;
  // His sound comes in much faster than it's played, so it can begin at once. Otherwise some silence goes first, and gaps in what comes in
  // don't become gaps in his voice.
  readonly isAhead?: boolean;
  // Refuses new work and cancels what runs, at once.
  readonly cancelWork: () => void;
  // Resolves when the farewell's last frame was handed over, or right away without one.
  readonly farewell: () => Promise<void>;
  readonly close: () => Promise<CloseReceipt>;
};

export type VoiceConnection = {
  readonly open: (
    identity: {
      readonly conversationId: string;
      readonly generation: number;
      // What the person has put on a press. He answers it first, as if they had just said it.
      readonly asks?: string;
      // Until then, another press can still follow, and then nobody wanted to talk. Everything free may begin before.
      readonly sure?: Promise<void>;
    },
    events: ConversationEvents,
  ) => VoiceConversation;
  readonly close: () => Promise<void>;
};

// One per authenticated connection, so an adapter can prepare what opens no provider session.
export type ConversationEngine = (identity: {
  readonly deviceId: string;
  readonly connectionId: string;
  // The digest of the credential this connection signed in with. It names the pairing's generation.
  readonly credential?: string;
}) => VoiceConnection;

export class ConversationError extends Error {
  readonly code: FailureCode;
  constructor(code: FailureCode, message: string) {
    super(message);
    this.name = "ConversationError";
    this.code = code;
  }
}
