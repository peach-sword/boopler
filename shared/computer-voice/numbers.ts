import type { SpokenLanguage } from "../v3-words.ts";

// The voice reads most numbers right by itself, such as "14:30 Uhr", "40,8", "5 Franken 50", "am 30. Dezember" or "2:30 pm". Here are the
// ones that it gets wrong, and each becomes something that it knows. They all come from real answers of three AIs. What came up in fewer than
// about 1 of 80 answers isn't here, see "Numbers" in the README.

const ones =
  "null eins zwei drei vier fünf sechs sieben acht neun zehn elf zwölf dreizehn vierzehn fünfzehn sechzehn siebzehn achtzehn neunzehn".split(
    " ",
  );
const tens = "zwanzig dreißig vierzig fünfzig sechzig siebzig achtzig neunzig".split(" ");

/** Up to 99. */
const inWords = (number: number) => {
  if (number < 20) return ones[number];
  const one = number % 10;
  const before = one === 0 ? "" : `${one === 1 ? "ein" : ones[one]}und`;
  return before + tens[Math.floor(number / 10) - 2];
};

const irregular: Readonly<Record<string, string>> = {
  1: "erste",
  3: "dritte",
  7: "siebte",
  8: "achte",
};
const ordinal = (number: number) =>
  irregular[number] ?? `${inWords(number)}${number < 20 ? "te" : "ste"}`;

/** "Ein" with the right ending. For a few nouns it's the wrong one, and that's still better than "eins Termin". */
const oneBefore = (noun: string, before: string) => {
  const ending = /(?:e|ung|[hk]eit|ion|son)$/.test(noun) ? "e" : "";
  if (noun === "Uhr" || !/^(?:in|vor|nach|seit|ab|mit|von)$/i.test(before)) return `ein${ending}`;
  return ending ? "einer" : "einem";
};

// "8.17" can be a time, "28.12." a date, and "26.2" a version. The voice reads them as "acht siebzehn", and that's right for most of them. So
// one only gets its "Komma" if something proves that it's a decimal: how it looks, a sum, or a unit. That one can also stand behind the
// second number, as in "von 1.25 auf 2.50 Prozent".
const isLarge = /^[1-9]\d*\.\d{3}$/;
const onlyDecimal = /^(?:0\.(?:\d|[6-9]\d|\d{3,})|\d+\.\d{4,})$/;
const sum =
  /\d (?:mal|plus|minus|(?:geteilt )?durch|[x×*/:]) \d[\d.,]* (?:ist|sind|macht|gibt|ergibt|ergeben|=)|(?:hälfte|drittel|viertel|prozent|wurzel) (?:von|aus) \d/iu;
/** "Das ergibt etwa …" and "Das Ergebnis ist …", but not "Das Ergebnis vom …" */
const result = /(?<!\p{L})erg[ie]b\p{L}*(?: (?!(?:am|vom|um|ab|bis) )\p{L}+){0,2}:? $/iu;
const unit = new RegExp(
  "^(?:(?:,| und| oder| bis| auf| ?[–-]) ?\\d+[.,]\\d+)*[ -]?(?:[%‰°]|(?:" +
    "\\p{L}*(?:meter|liter|gramm|watt|volt|ampere|hertz|byte|bit|kalorien|löffel|stunden?|minuten?|sekunden?)|" +
    "prozent|promille|grad|kilo|tonnen?|pfund|zoll|hektar|bar|ps|tassen?|tagen?|wochen?|monaten?|jahren?|millionen?|milliarden?|mio|mrd|punkten?|" +
    "sternen?|zimmern?|mal|dollar|von \\d+ (?:punkten|sternen)|[kcm]?m[²³]?|[kmµ]?g|[cdm]?l|k?wh?|[kmgt]b)(?![\\p{L}\\d]))",
  "iu",
);

const inGerman = (text: string) =>
  text
    // 20.05 Uhr, 6.30–21.30 Uhr, and 8.15, 9.15 und 10.15 Uhr
    .replace(
      /(?<![\d.])(\d{1,2})\.(\d\d)(?=(?:(?:,| und| oder| bis| ?[–-]) ?\d{1,2}[.:]\d\d)* Uhr)/g,
      "$1:$2",
    )
    // 9 Uhr 00 and 20 Uhr 05
    .replace(/(\d Uhr) 0(\d)(?!\d)/g, (_, hour: string, minute: string) =>
      minute === "0" ? hour : `${hour} ${minute}`,
    )
    // 21.5 Grad, 2.50 Prozent and 0.75, but not 2.997, and none that can be a time, a date or a version
    .replace(/(?<![\d.\p{L}])\d+\.\d+(?!\.?\d)/gu, (number, at: number, all: string) => {
      const isDecimal =
        onlyDecimal.test(number) ||
        sum.test(all) ||
        result.test(all.slice(0, at)) ||
        unit.test(all.slice(at + number.length));
      return isDecimal && !isLarge.test(number) ? number.replace(".", ",") : number;
    })
    // etwa 1 Stunde and In 1 Stunde, but not SRF 1, Gleis 1, 8,1 Prozent or 1 Komma 5
    .replace(
      /(^(?:In|Vor|Nach|Seit|Ab|Mit|Von|Um|Noch|Nur|Für|Etwa) |(?<!\p{L})\p{Ll}+ |^|[,;:] |\()1 (?=(?!Komma)(\p{Lu}\p{Ll}+))/gu,
      (_, before: string, noun: string) => `${before}${oneBefore(noun, before.trim())} `,
    )
    // der 16. Präsident, auf dem 3. Platz and vom 6. bis 14. Februar. Not after "die": "die 3." can be number three, too.
    .replace(
      /(?<!\p{L})((?:(?:in|aus|von|mit|bei|zu|nach|seit|auf|an|vor) )?der|das|dem|den|des|am|im|zum|zur|vom|beim) (\d{1,2})\. (?=\p{L})/giu,
      (_, article: string, number: string) =>
        `${article} ${ordinal(Number(number))}${/^(?:der|das)$/i.test(article) ? "" : "n"} `,
    )
    // 1889, but not 0900 1234 56
    .replace(
      /(?<![\d.,:'’/\p{L}]|\d |(?:^|\s)[-−])(1[1-9])(\d\d)(?!\d|[.,:'’/]\d)/gu,
      (_, hundreds: string, rest: string) =>
        `${inWords(Number(hundreds))}hundert${rest === "00" ? "" : inWords(Number(rest))}`,
    );

const months =
  "January|February|March|April|May|June|July|August|September|October|November|December";
const dayFirst = new RegExp(`(\\p{L}*)(,? ?)(?<![\\d.,:])(\\d{1,2}) (${months})`, "gu");
const days = new RegExp(`((?:${months}) \\d{1,2} to \\d{1,2})(?=[,.;:!?)]|$| (?:and|in) )`, "g");

const inEnglish = (text: string) =>
  text
    // on 31 March, but every 31st March. The voice also makes "thirty-first" out of "31th".
    .replace(dayFirst, (_, word: string, gap: string, day: string, month: string) =>
      /^(?:on|by|until|till|since|from|of|before|after|is|was|\w+day)$/i.test(word)
        ? `${word}${gap}the ${day}th of ${month}`
        : `${word}${gap}${day}th ${month}`,
    )
    // February 6 to 14
    .replace(days, "$1th");

type Style = {
  /** What stands before the decimals, and what between thousands. In German it's the other way round. */
  readonly point: string;
  readonly comma: string;
  /** What the voice takes between thousands. */
  readonly gap: string;
  readonly per: string;
  readonly signs: Readonly<Record<string, string>>;
};
const styles: Readonly<Record<SpokenLanguage, Style>> = {
  de: {
    point: ",",
    comma: ".",
    gap: " ",
    per: " pro ",
    signs: { CHF: "Franken", "€": "Euro", g: "Gramm", dl: "Deziliter" },
  },
  en: {
    point: ".",
    comma: ",",
    gap: ",",
    per: " per ",
    signs: { CHF: "francs", "€": "euros", g: "grams", dl: "deciliters" },
  },
};

/**
 * An amount in every way that pages write it: CHF 4.50, 4,50 €, CHF 2'997.–, CHF 2 997.50, 2.997,50 €/Monat. But 1,789 Euro for a litre of
 * petrol isn't a thousand. What this doesn't understand as a whole, such as CHF 20–30 or 2.5 Millionen Euro, stays as it is: half an amount is
 * another price.
 */
const moneyIn = ({ comma, point }: Style) => {
  const thousands = `(?:[ '’${comma}]\\d{3})+|(?:[${point}]\\d{3}){2,}|[${point}]\\d{3}(?=[${comma}](?:\\d\\d(?!\\d)|[–-]))`;
  const amount = `([1-9]\\d{0,2}(?:${thousands})|\\d+)(?:[.,](\\d+|[–-]))?`;
  const goesOn =
    "[ .,'’]?\\d| ?(?:[–-]|bis|to) ?\\d|-\\p{L}| (?:Mio|Mrd|[Mm]illi|billi|Komma|point)";
  const after =
    "(?: ?(CHF|€|Franken|Swiss francs|francs|[Ee]uros?)(?!\\p{L}))?( ?/ ?(?=\\p{L}|\\d+ ?[gml]))?";
  return new RegExp(`(?<![\\d.,'’€$£])(?:(CHF|€) ?)?${amount}(?!${goesOn})${after}`, "gu");
};
const money = { de: moneyIn(styles.de), en: moneyIn(styles.en) };

const withMoney = (text: string, language: SpokenLanguage) =>
  // Zone 2 CHF 540 isn't 2540.
  text
    .replace(/(\d) (?=(?:CHF|€) ?\d)/g, "$1, ")
    .replace(
      money[language],
      (
        found,
        before?: string,
        number = "",
        rest = "",
        after?: string,
        slash = "",
        at = 0,
        all = "",
      ) => {
        const sign = before ?? after;
        if (sign === undefined) return found;
        const { gap, per, point, signs } = styles[language];
        const amount = number.replace(/\D/g, "").replace(/\B(?=(?:\d{3})+$)/g, gap);
        const cents = /^(?:0+|[–-])$/.test(rest) ? "" : rest;
        const name = signs[sign] ?? sign;
        const end = slash && per;
        const isRange = /\d ?(?:[–-]|bis|to) ?$/.test(all.slice(0, at));
        if (isRange || (cents && (cents.length !== 2 || amount === "0")))
          return `${amount}${cents && point + cents} ${name}${end}`;
        // 129 Euro 90, 4 Franken 5, ein Franken 50 and 1 franc 50
        const one = language === "de" ? `ein ${name}` : `1 ${name.replace(/s$/, "")}`;
        return `${amount === "1" ? one : `${amount} ${name}`}${cents && ` ${Number(cents)}`}${end}`;
      },
    );

/** What the voice gets instead of these numbers. */
export const withNumbers = (text: string, language: SpokenLanguage) => {
  const { gap, signs } = styles[language];
  const said = withMoney(text, language)
    // 42 g and 6 dl
    .replace(
      /(\d) ?(dl|g)(?![\p{L}\d-])/gu,
      (_, digit: string, sign: string) => `${digit} ${signs[sign]}`,
    )
    // 2'997 and 3.913.644
    .replace(/(?<![-\d])\d{1,3}(?:(?:['’]\d{3})+(?!\d)|(?:\.\d{3}){2,}(?![.,]?\d))/g, (number) =>
      number.replace(/\D/g, gap),
    );
  return language === "de" ? inGerman(said) : inEnglish(said);
};
