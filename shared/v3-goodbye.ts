// The voice often answers a goodbye and forgets to pass it on, so the host listens for one itself. A
// sentence counts only when nothing is left of it without the goodbye and polite words. So plain
// thanks, "okay", a quote and a question about the word "tschüss" end nothing right away. Standalone
// thanks still arm a short quiet countdown, in case the person is done after all.
const goodbyes = [
  ["das war's", "das war es", "das war alles", "das ist alles", "das wär's", "das wäre alles"],
  ["mehr brauche ich nicht", "ich brauche nichts mehr", "sonst nichts", "ich bin fertig"],
  ["tschüss", "tschüs", "tschau", "ciao", "ade", "adieu", "auf wiedersehen", "auf wiederhören"],
  ["bis bald", "bis später", "bis dann", "bis morgen", "gute nacht", "hör auf zuzuhören"],
  ["that's it", "that is it", "that's all", "that is all", "that will be all", "that'll be all"],
  ["nothing else", "i'm done", "i am done", "we're done", "we are done", "stop listening"],
  ["that's all i needed", "we're done here", "talk to you later"],
  ["goodbye", "good bye", "bye bye", "bye", "see you later", "see you", "see ya", "good night"],
].flat();
const thanks = [
  [
    "vielen lieben dank",
    "herzlichen dank",
    "tausend dank",
    "besten dank",
    "vielen dank",
    "danke vielmals",
    "danke vielmal",
    "danke schön",
    "dankeschön",
    "danke sehr",
    "ich danke dir",
    "danke dir",
    "danke",
    "merci vielmals",
    "merci vielmal",
    "merci vilmal",
    "merci dir",
    "merci",
  ],
  [
    "thank you very much",
    "thank you so much",
    "thanks very much",
    "thanks so much",
    "thanks a lot",
    "many thanks",
    "thank you",
    "thanks",
  ],
].flat();
const polite = [
  ["für heute", "für die hilfe", "für deine hilfe", "für alles", "dafür", "dir"],
  ["okay", "ok", "alles klar", "super", "perfekt", "sehr gut", "gut", "prima", "toll", "genau"],
  ["easy", "ja", "nein", "nee", "dann", "so", "schon", "erstmal", "von mir", "und", "also"],
  ["for today", "for the help", "for your help", "for everything", "for that", "for now"],
  ["alright", "all right", "great", "perfect", "good", "cool", "awesome", "from me"],
  [
    "yes",
    "yeah",
    "no",
    "well",
    "then",
    "and",
    "so",
    "really",
    "hey",
    "boopler",
    "buttler",
    "butler",
  ],
].flat();

const lettersOf = (text: string) =>
  ` ${text
    .toLowerCase()
    .replace(/['’‘`´]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()} `;
// The longest first, so "danke dir" doesn't leave "dir" behind.
const without = (text: string, phrases: readonly string[]) =>
  phrases
    .map(lettersOf)
    .toSorted((a, b) => b.length - a.length)
    .reduce((rest, phrase) => {
      let next = rest;
      while (next.includes(phrase)) next = next.replaceAll(phrase, " ");
      return next;
    }, text);

const politeWithThanks = [...thanks, ...polite];

export const isGoodbye = (text: string) => {
  const said = lettersOf(text);
  const rest = without(said, goodbyes);
  return rest !== said && without(rest, politeWithThanks).trim() === "";
};

export const isThanks = (text: string) => {
  const said = lettersOf(text);
  if (without(said, goodbyes) !== said) return false;
  const rest = without(said, thanks);
  return rest !== said && without(rest, polite).trim() === "";
};

// Recognizers write stage directions or punctuation for non-speech noise (e.g. "[Musik]", "(Husten)", "♪", "...").
export const hasSpokenWords = (text: string) =>
  /[\p{L}\p{N}]/u.test(text.replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, ""));
