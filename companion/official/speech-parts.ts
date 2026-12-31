type Speaker = "user" | "assistant";

// GPT-Live sends pieces of what was said, about half a second late, and never says that a question
// or an answer is over. In earlier voice recordings the pieces of one spoken sentence came up to 0.9 s
// apart, and only a pause to think took longer. This decides nothing about whose turn it is: OpenAI
// does that. It only cuts the transcript for the tools and the memory, and the host joins the parts of
// one order again when a longer pause split it.
export const quietAfterMs = 900;
// OpenAI handed the words over, so the turn is over and only the late pieces are missing.
const handedOverMs = 500;

export const createSpeechParts = (
  hear: (speaker: Speaker, text: string, isFinal: boolean) => void,
  quietMs = quietAfterMs,
) => {
  const open = new Map<Speaker, { text: string; timer?: ReturnType<typeof setTimeout> }>();
  let expected: string | undefined;

  const end = (speaker: Speaker) => {
    const part = open.get(speaker);
    if (!part) return;
    clearTimeout(part.timer);
    open.delete(speaker);
    hear(speaker, "", true);
  };
  const endAfter = (speaker: Speaker, ms: number) => {
    const part = open.get(speaker);
    if (!part) return;
    clearTimeout(part.timer);
    part.timer = setTimeout(() => end(speaker), ms);
  };

  return {
    piece: (speaker: Speaker, text: string) => {
      const part = open.get(speaker) ?? { text: "" };
      open.set(speaker, part);
      part.text += text;
      hear(speaker, text, false);
      if (speaker === "assistant" && expected !== undefined && part.text.trim() === expected) {
        expected = undefined;
        return end(speaker);
      }
      endAfter(speaker, quietMs);
    },
    handedOver: () => endAfter("user", Math.min(handedOverMs, quietMs)),
    // Boopler says exactly this next, as a part of its own.
    expect: (text: string) => {
      end("assistant");
      expected = text.trim();
    },
    end: () => {
      end("user");
      end("assistant");
    },
  };
};
