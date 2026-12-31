export type SpeechLanguage = "en" | "de";

export const maxSentenceChars = 240;
export const maxTextDeltaChars = 2048;

const abbreviation =
  /(?:\b(?:dr|mr|mrs|ms|prof|st|ca|nr|str|min|sec|etc|bzw|usw|vgl|abb|dipl|med)|\b\p{L})$/iu;
const germanDateArticles = "bis zum|am|zum|vom|ab|seit|bis|der|den|des|dem";
const fullGermanMonths =
  "Januar|Jänner|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember";
const unambiguousGermanMonthAbbrev = "Jän|Febr|Feb|Mär|Mrz|Apr|Aug|Sept|Sep|Okt|Nov|Dez";
const germanMonthAbbrev = `Jan|Jun|Jul|${unambiguousGermanMonthAbbrev}`;
const germanMonthSplitAbbrev = new RegExp(
  `(?<![\\p{L}\\d])(?:\\d{1,2}\\.\\s+(?:${germanMonthAbbrev})|(?:im|anfang|mitte|ende)\\s+(?:jan|jun|jul)|(?:${unambiguousGermanMonthAbbrev}))$`,
  "iu",
);
const ordinal = /\b\d{1,2}$/;
const continuation = /^[\p{L}\d]/u;

// Wait for lookahead across provider deltas, including split decimal points and initials.
export const createSentenceSplitter = (language: SpeechLanguage) => {
  let pending = "";

  const drain = function* (final: boolean): Generator<string> {
    while (pending) {
      let boundary = 0;
      for (const match of pending.matchAll(/[.!?]+[”’"')\]]*(?=\s|$)/gu)) {
        const start = match.index;
        const end = start + match[0].length;
        const next = pending.slice(end).trimStart();
        const prefix = pending.slice(0, start);
        const ambiguous =
          match[0] === "." &&
          (abbreviation.test(prefix) ||
            (language === "de" &&
              ((ordinal.test(prefix) && (!next || continuation.test(next))) ||
                germanMonthSplitAbbrev.test(prefix))));
        const possibleDecimal = match[0] === "." && end === pending.length && /\d$/.test(prefix);
        if (!next && !final && (possibleDecimal || ambiguous)) break;
        if (ambiguous && next) continue;
        boundary = end;
        break;
      }
      if (!boundary && final) boundary = pending.length;
      if (!boundary && pending.length <= maxSentenceChars) break;
      if (!boundary || boundary > maxSentenceChars) {
        // Long punctuation-free replies fail closed if a single token cannot fit.
        boundary = pending.lastIndexOf(" ", maxSentenceChars);
        if (boundary <= 0) throw new Error("speech sentence limit");
      }
      const sentence = pending.slice(0, boundary).trim();
      pending = pending.slice(boundary).trimStart();
      if (sentence) yield sentence;
    }
  };

  return {
    push(delta: string) {
      if (delta.length > maxTextDeltaChars) throw new Error("speech text delta limit");
      pending += delta;
      return drain(false);
    },
    flush: () => drain(true),
    // What hasn't come out yet, for somebody who can't wait for the end of a sentence.
    rest: () => pending,
    // Forgets it, because they have used it.
    drop: () => {
      pending = "";
    },
  };
};

const germanMonthNames: Readonly<Record<string, string>> = {
  jan: "Januar",
  jän: "Jänner",
  feb: "Februar",
  febr: "Februar",
  mär: "März",
  mrz: "März",
  apr: "April",
  jun: "Juni",
  jul: "Juli",
  aug: "August",
  sep: "September",
  sept: "September",
  okt: "Oktober",
  nov: "November",
  dez: "Dezember",
};
const days = [
  "",
  "ers",
  "zwei",
  "drit",
  "vier",
  "fünf",
  "sechs",
  "sieb",
  "ach",
  "neun",
  "zehn",
  "elf",
  "zwölf",
  "dreizehn",
  "vierzehn",
  "fünfzehn",
  "sechzehn",
  "siebzehn",
  "achtzehn",
  "neunzehn",
  "zwanzig",
  "einundzwanzig",
  "zweiundzwanzig",
  "dreiundzwanzig",
  "vierundzwanzig",
  "fünfundzwanzig",
  "sechsundzwanzig",
  "siebenundzwanzig",
  "achtundzwanzig",
  "neunundzwanzig",
  "dreißig",
  "einunddreißig",
];
const germanOrdinal = (day: number, article: string | undefined): string | undefined => {
  const stem = days[day];
  if (!stem) return undefined;
  const ending = !article ? "r" : article.toLowerCase() === "der" ? "" : "n";
  return stem + (day < 20 ? "te" : "ste") + ending;
};
const germanDate = new RegExp(
  `(?<![\\p{L}\\d])(?:(${germanDateArticles})\\s+)?(\\d{1,2})\\.\\s+(?:(${fullGermanMonths})|(${germanMonthAbbrev})(\\.)?)(?![\\p{L}\\d])`,
  "giu",
);
const germanStandaloneMonth = new RegExp(
  `(?<![\\p{L}\\d])(?:(im|anfang|mitte|ende)\\s+(jan|jun|jul)\\.|(${unambiguousGermanMonthAbbrev})\\.)(?![\\p{L}\\d])`,
  "giu",
);

// Keep the provider's literal text in the transcript. Only the spoken form changes.
export const textForSpeech = (text: string, language: SpeechLanguage): string => {
  if (language === "en") return text;
  return text
    .replace(
      germanDate,
      (
        match,
        article: string | undefined,
        number: string,
        fullMonth: string | undefined,
        abbrevMonth: string | undefined,
        dot: string | undefined,
        offset: number,
        source: string,
      ) => {
        const spokenOrdinal = germanOrdinal(Number(number), article);
        const month = fullMonth ?? germanMonthNames[(abbrevMonth ?? "").toLowerCase()];
        if (!spokenOrdinal || !month) return match;
        const suffix = dot && source.slice(offset + match.length).trim() === "" ? "." : "";
        return `${article ? `${article} ` : ""}${spokenOrdinal} ${month}${suffix}`;
      },
    )
    .replace(
      germanStandaloneMonth,
      (
        match,
        lead: string | undefined,
        leadMonth: string | undefined,
        abbrev: string | undefined,
        offset: number,
        source: string,
      ) => {
        const month = germanMonthNames[(leadMonth ?? abbrev ?? "").toLowerCase()];
        if (!month) return match;
        const suffix = source.slice(offset + match.length).trim() === "" ? "." : "";
        return `${lead ? `${lead} ` : ""}${month}${suffix}`;
      },
    )
    .replace(
      /(\d),(\d+)/g,
      (_, whole: string, fraction: string) => `${whole} Komma ${[...fraction].join(" ")}`,
    )
    .replace(/\bz\.\s*B\./gi, "zum Beispiel")
    .replace(/\bd\.\s*h\./gi, "das heisst")
    .replace(/\bu\.\s*a\./gi, "unter anderem");
};
