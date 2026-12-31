import type { SpokenLanguage } from "./v3-words.ts";

// Whether somebody spoke German or English, and in which of the two he has to say a sentence. The words decide first. Where they don't
// tell, such as in "Schönen Feierabend", the letters do. Undefined if both don't.

const words = (list: string) => new Set(list.trim().split(/\s+/));
// Without the ones that exist in both, such as "an", "in", "was", "am", "war", "die", "so", "bald", "fast", "gut" and "mag".
const german = words(`
  der das den dem des ein eine einen einem einer eines und oder aber ist sind bin bist sein wird werden wurde ich du er sie es wir ihr
  mich dich mir dir uns euch nicht nichts kein keine keinen mein meine meinen dein deine deinen sein seine wie wer wo wann warum wieso
  welche welcher welches bitte danke mit auf zu zum zur im ins vom von für bei beim nach über unter vor aus auch noch schon jetzt heute
  morgen gestern hier dort dann wenn weil dass ob ja nein mal kann kannst können muss soll sollen will möchte hast hat haben habe hatte
  um uhr grad steht gibt geht macht mach stell setz schreib sag schau zeig erinnere lösch viel viele mehr sehr ganz alles klar gern
  gerne eins zwei drei vier fünf sechs sieben acht neun zehn elf zwölf halb viertel etwa ungefähr wieder leider genau stimmt erledigt
`);
const english = words(`
  the and or but is are be been being i you he she it we they me him us them my your our their not no nothing yes what how who where
  when why which please thanks thank with on to of for from at by about into over after before also still already now today tomorrow
  yesterday here there then if because that this these those can could should would will shall must have has had do does did done don't
  it's i'm i've i'll that's there's let's one two three four five six seven eight nine ten eleven twelve half past quarter o'clock
  degrees sure okay right just very much many more all some any set put turn move add delete remind tell give get
`);
const germanLetters = /[äöüß]|sch|cht|tz|pf|ung\b|eit\b|ein|ie[rnl]|\b(?:ge|ver|zer)[a-zäöü]{3,}/g;
const englishLetters =
  /th|wh|ing\b|ght|ee|oo|ly\b|ck\b|ay\b|[^aeiou]y\b|'(?:s|re|ve|ll|t|m|d)\b|w[aeiou]/g;

export const spokenLanguageOf = (text: string): SpokenLanguage | undefined => {
  const plain = text.toLowerCase().replaceAll("’", "'");
  const all = plain.match(/[\p{L}']+/gu) ?? [];
  const count = (list: ReadonlySet<string>) => all.filter((word) => list.has(word)).length;
  const byWords = count(german) - count(english);
  if (byWords !== 0) return byWords > 0 ? "de" : "en";
  const byLetters =
    (plain.match(germanLetters)?.length ?? 0) - (plain.match(englishLetters)?.length ?? 0);
  return byLetters === 0 ? undefined : byLetters > 0 ? "de" : "en";
};
