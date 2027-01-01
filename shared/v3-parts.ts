import type { Transcript } from "./turn-words.ts";

export type ConversationObserver = (
  event: string,
  fields: Readonly<Record<string, unknown>>,
) => void;

type Role = "user" | "assistant";

export type TranscriptPiece = {
  readonly role: Role;
  // A delta's piece, or what the provider sent as the whole part at its end.
  readonly text: string;
  readonly isFinal: boolean;
  readonly isClosing: boolean;
  readonly utterance?: number;
  // When this part began in memory, if it opened one there.
  readonly at?: string;
};

const wordsOf = (text: string): Transcript =>
  text.trim() === ""
    ? { state: "missing", reason: "empty-transcript" }
    : { state: "text", text: text.trim() };

const lettersOf = (text: string) => text.toLowerCase().replaceAll(/[^\p{L}\p{N}]/gu, "");

// The end of a part repeats what its deltas brought, often with other spacing or punctuation. Only
// what it adds after them is new.
const bringsWords = (text: string, before: string, isFinal: boolean) => {
  const letters = lettersOf(text);
  if (!isFinal) return letters !== "";
  const known = lettersOf(before);
  return letters.length > known.length && letters.startsWith(known);
};

// Numbers the provider's transcript parts, which carry no ID of their own. A delta is recorded
// without its words: a credential can arrive in pieces that no redaction recognizes one by one.
export const createPartRecorder = (observe: ConversationObserver) => {
  const begun = { user: 0, assistant: 0 };
  const open = new Map<Role, { readonly part: number; text: string }>();
  let hasNewUserWords = false;

  return {
    hear: ({ role, text, isFinal, isClosing, utterance, at }: TranscriptPiece) => {
      const known = open.get(role);
      const current = known ?? { part: (begun[role] += 1), text: "" };
      const isNewReply = role === "assistant" && !known;
      const spoken = isFinal ? text.trim() || current.text : text;
      const isNewFromUser = role === "user" && bringsWords(text, current.text, isFinal);
      current.text += text;
      if (isFinal) open.delete(role);
      else open.set(role, current);
      observe("part", {
        role,
        part: current.part,
        state: isFinal ? "completed" : "partial",
        phase: isClosing ? "closing" : "open",
        ...(utterance === undefined ? {} : { utterance }),
        ...(at === undefined ? {} : { at }),
        ...(isNewReply ? { newUserWords: hasNewUserWords } : {}),
        chars: spoken.length,
        ...(isFinal ? { words: wordsOf(spoken) } : {}),
      });
      if (isNewReply) hasNewUserWords = false;
      if (isNewFromUser) hasNewUserWords = true;
    },
    hostSpeech: () => observe("host-speech", {}),
    // The newest part whose words had begun. Which of them were already played isn't known.
    interrupted: (utterance: number) => {
      if (begun.assistant === 0) return;
      observe("part", {
        role: "assistant",
        part: begun.assistant,
        state: "interrupted",
        transcriptOpen: open.has("assistant"),
        utterance,
      });
    },
    // The provider never reported the end of these parts.
    end: () => {
      for (const [role, { part, text }] of open)
        observe("part", {
          role,
          part,
          state: "unfinished",
          chars: text.length,
          words: wordsOf(text),
        });
      open.clear();
    },
  };
};
