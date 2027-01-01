import type { Part } from "./record.ts";

export type HeardPiece = {
  readonly source: "user" | "assistant";
  // A piece as it arrives, or the whole text with the provider's own end of the part.
  readonly text: string;
  readonly isFinal: boolean;
  // How many utterances were heard from the room until now.
  readonly utterance: number;
  // Why this part must not be remembered, if so.
  readonly leaveOut?: "echo" | undefined;
};

type SpokenPart = {
  readonly source: "user" | "assistant";
  readonly at: string;
  readonly utterance: number;
  text: string;
  leaveOut?: "echo" | undefined;
  isInterrupted: boolean;
};

// Turns one conversation's transcript into parts to remember. Each is handed over once the provider
// ends it. An interruption marks the answer it cut, also when that answer was handed over before.
// Who a part was for, and whether an answer is whole, stays open: these are tentative notes.
export const createPartKeeper = ({
  save,
  interrupt,
  leftOut = () => undefined,
  now = () => new Date(),
}: {
  readonly save: (part: Part) => void;
  readonly interrupt: (at: string) => void;
  readonly leftOut?: (part: Pick<SpokenPart, "source" | "leaveOut">) => void;
  readonly now?: () => Date;
}) => {
  const open = new Map<SpokenPart["source"], SpokenPart>();
  // Boopler's part that began last.
  let newest: SpokenPart | undefined;
  // Sound was cut whose words weren't reported yet.
  let isCutAhead = false;

  const handOver = ({ source, at, text, leaveOut, isInterrupted }: SpokenPart) => {
    if (leaveOut) return leftOut({ source, leaveOut });
    save({ at, source, text, ...(isInterrupted ? { interrupted: true } : {}) });
  };

  const begin = (source: SpokenPart["source"], utterance: number) => {
    const isAnswer = source === "assistant";
    const part: SpokenPart = {
      source,
      at: now().toISOString(),
      utterance,
      text: "",
      isInterrupted: isAnswer && isCutAhead,
    };
    if (isAnswer) {
      newest = part;
      isCutAhead = false;
    }
    open.set(source, part);
    return part;
  };

  return {
    hear: ({ source, text, isFinal, utterance, leaveOut }: HeardPiece): string | undefined => {
      if (!open.has(source) && !text.trim()) return undefined;
      const part = open.get(source) ?? begin(source, utterance);
      const { at } = part;
      part.leaveOut ??= leaveOut;
      if (!isFinal) {
        part.text += text;
        return at;
      }
      part.text = text.trim() || part.text;
      open.delete(source);
      handOver(part);
      part.text = "";
      return at;
    },
    // Boopler's sound began anew.
    sounds: () => {
      isCutAhead = false;
    },
    // Somebody talked over sound that began after this many utterances. A part from before those
    // words belongs to an earlier answer.
    interrupted: (utterance: number) => {
      if (!newest || (open.get("assistant") !== newest && newest.utterance < utterance)) {
        isCutAhead = true;
        return;
      }
      if (newest.isInterrupted) return;
      newest.isInterrupted = true;
      if (open.get("assistant") !== newest && !newest.leaveOut) interrupt(newest.at);
    },
    // The conversation is over, and the provider may never end the answer it was giving. So it stays as an
    // interrupted one. Without it, the memory would end with the question alone, and the voice would
    // answer that one at the start of the next conversation.
    end: () => {
      const answer = open.get("assistant");
      if (answer?.text.trim()) handOver({ ...answer, isInterrupted: true });
      open.clear();
      newest = undefined;
    },
  };
};
