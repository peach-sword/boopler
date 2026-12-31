import { createSentenceSplitter, textForSpeech } from "../speech/sentences.ts";
import type { SpokenLanguage } from "../v3-words.ts";
import { spokenLanguageOf } from "../spoken-language.ts";
import { withNumbers } from "./numbers.ts";

// Cuts an answer that's still coming into pieces that he can say. A sentence at a time sounds best. Only the first piece may be
// shorter, because until then everybody waits. After a tool, they wait again.

export type Piece = { readonly text: string; readonly language: SpokenLanguage };

const leastWords = 4;
// A clause ends here, and he'd take a breath there anyway.
const clauseEnd = /\S(?:[,;:]|\s[–—-])(?=\s)/gu;

const wordCount = (text: string) => text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0;

/** Text AIs write marks that nobody says, although they're told not to. Small ones also write what's only meant for us. */
export const withoutMarks = (text: string) =>
  text
    .replace(/\[quiet\]?|\bend_conversation\b(?:\(\))?/gi, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, "")
    .replace(/[*_`#>|]+/g, "")
    .replace(/\p{Extended_Pictographic}|\u200d|\ufe0f/gu, "")
    .replace(/\s+/g, " ")
    .trim();

export const createPieces = (language: SpokenLanguage) => {
  // The rules for both languages are the same, except for dates, where German has a dot. So the German ones are right for both.
  const splitter = createSentenceSplitter("de");
  let last = language;
  let isFirst = true;
  let isLate = false;

  const pieceOf = (text: string): readonly Piece[] => {
    const said = withoutMarks(text);
    if (wordCount(said) === 0) return [];
    last = spokenLanguageOf(said) ?? last;
    isFirst = false;
    return [{ text: said, language: last }];
  };
  const piecesOf = (sentences: Iterable<string>) => [...sentences].flatMap(pieceOf);

  const firstClause = (): readonly Piece[] => {
    if (!isFirst) return [];
    const begun = splitter.rest();
    const end = [...begun.matchAll(clauseEnd)]
      .map(({ 0: found, index }) => index + found.length)
      .find((at) => wordCount(begun.slice(0, at)) >= leastWords);
    if (end === undefined) return [];
    splitter.drop();
    return [...pieceOf(begun.slice(0, end)), ...piecesOf(splitter.push(begun.slice(end)))];
  };

  return {
    push: (delta: string): readonly Piece[] => {
      const found = piecesOf(splitter.push(delta));
      return isLate ? [...found, ...firstClause()] : found;
    },
    /** The first sentence takes too long. From now on, its first clause is enough, as soon as it's there. */
    hurry: (): readonly Piece[] => {
      isLate = true;
      return firstClause();
    },
    /** Everything until here, such as before a tool. What comes after it is a new beginning. */
    flush: (): readonly Piece[] => {
      const found = piecesOf(splitter.flush());
      isFirst = true;
      isLate = false;
      return found;
    },
  };
};

// Swiss texts have no "ß", but a voice says "Strasse" with a short "a" then. These words have it everywhere else. Where both exist, such
// as "Masse" and "Busse", nothing changes.
const withSharpS = new RegExp(
  `(?<=^|[^\\p{L}])(\\p{L}*?)(${[
    "strass",
    "gross",
    "gröss",
    "grüss",
    "gruss",
    "süss",
    "fuss(?!i)",
    "füss",
    "spass",
    "späss",
    "heiss",
    "weiss",
    "dreissig",
    "draussen",
    "ausser",
    "äusser",
    "schliess",
    "giess",
    "geniess",
    "fliess",
    "schiess",
    "beiss",
    "reiss",
    "fleiss",
    "schweiss",
    "stoss",
    "stöss",
    "bloss",
    "mässig",
    "gemäss",
    "liess",
    "hiess",
    "stiess",
  ].join("|")})`,
  "giu",
);

/** What the voice gets. The transcript keeps the words as they were written. */
export const toSay = ({ text, language }: Piece) => {
  const said = withNumbers(text, language);
  return language === "en"
    ? said
    : textForSpeech(said, "de").replace(
        withSharpS,
        (_, before: string, word: string) => before + word.replace(/ss/i, "ß"),
      );
};
