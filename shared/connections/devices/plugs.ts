import type { Thing } from "./things.ts";

const groups = (words: string) =>
  words
    .split(/[|\n]/)
    .map((group) => group.trim().split(/\s+/))
    .filter(([first]) => first);
/** In English and the languages of Switzerland, and what's between two lines means the same. */
const rooms = groups(
  `keller cellar basement cave cantina | küche kitchen cuisine cucina | bad badezimmer bath bathroom bain bains bagno | stube wohnzimmer living salon soggiorno salotto
  schlafzimmer bed bedroom chambre | esszimmer dining | kinderzimmer kids | gästezimmer guest | büro arbeitszimmer office study bureau ufficio | waschküche laundry
  flur gang diele korridor hall hallway corridor couloir corridoio | eingang entrance entrée ingresso | estrich dachboden attic | dach | werkstatt workshop | garage garagen
  garten garden jardin giardino | terrasse terrassen terrace patio terrazza | balkon balcony balcon balcone | haus house maison casa | salle | reduit pantry | lager storage | shed
  links left gauche sinistra | rechts right droite destra | oben upstairs top | unten downstairs bottom | vorne front | hinten back | mitte middle
  aussen draussen outdoor outside | innen indoor inside`,
);
/** Also with a word before it, such as "Schlafzimmer" or "Waschküche". */
const places = [
  String.raw`\p{L}*(?:zimmer|raum|küchen?|keller|garten|haus|boden|kammer|room)`,
  ...rooms.flat(),
  "[ekou]g",
].join("|");
/** What people call the thing itself. */
const plugs = String.raw`steck(?:dosen?|er)(?:leiste)?|plugs?|sockets?|outlets?|prises?|pres[ae]|schalter|relais|relays?|relè`;
const articles = "in|im|the|der|die|das|de|la|du";
const small = String.raw`${articles}|\p{L}`;
const itself = [
  plugs,
  "power|smart|main|strip|leiste|switch|multi|mehrfach|zwischen|funk|modul|module|adapter|matter|zigbee",
  // As Shelly calls them, and others, such as "Hue smart plug 1" or "TRETAKT Smart plug" from IKEA.
  "shelly|plus|pro|mini|gen|g|s|pm",
  "hue|philips|ikea|tretakt|inspelning|åskväder|eve|energy|tapo|kasa|tp|link|meross|aqara|innr|osram|wi|fi|wlan",
  String.raw`\d`,
].join("|");
/** A number of their maker, such as "e4b063d7c2a4" or "P110M". It only counts once and at the end, or a long name would stop the program for minutes. */
const serial = String.raw`[\da-f]{4,}|\p{L}{1,3}\d{2,}\p{L}{0,3}`;
const nothing = new RegExp(`^(?:(?:${places})?(?:${itself})*(?:${serial})?|${small})$`, "iu");
export const wordsIn = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
/** On a "Smart Light Switch", there's a lamp. That's the only thing that a maker can know. */
const light = /licht|light|lamp|leucht|lumi|dimm/u;
export const saysLight = (name: string) => light.test(name.toLowerCase());
/**
 * Whether nobody can tell from its name what hangs on a plug, such as "Keller", "Plug S Gen3" or "Steckdose 2", or what its maker calls it. It can be the
 * freezer. So "turn everything off" leaves it on, and he only switches it off if somebody means exactly that one. His AI alone switched "Keller" off
 * almost every time.
 */
export const saysNothing = (name: string, makers: readonly string[] = []) => {
  const theirs = new Set(makers.flatMap(wordsIn).filter((word) => !light.test(word)));
  return wordsIn(name).every((word) => theirs.has(word) || nothing.test(word));
};

const alwaysOn = new RegExp(
  [
    String.raw`freezer|fridge|refrigerator|router|modem|\bnas\b|(?<!ob)server|aquarium|fish ?tank|terrarium|alarm|wi-?fi|access point`,
    String.raw`gefrier|tiefkühl|(?:wein)?kühl(?:schrank|truhe|box)|weinkühler|wine cooler|wlan`,
    String.raw`congélateur|frigo|réfrigérateur|routeur|serveur|congelatore|acquario|allarme`,
    // The router by its own name, and what other devices need, so that anybody can reach them.
    String.raw`(?:fritz|live|connect).?box|speedport|\binternet\b(?! ?radio)|repeater|gateway|\bbridge\b|\bhub\b|home ?assistant`,
    // What watches over a home or a child, or calls for help.
    String.raw`kamera|camera|caméra|klingel\b|doorbell|sonnette|citofono|baby ?(?:phon|fon|monitor|cam)|smoke|rauchmelder|notruf|emergency`,
    // A relay for the heating. In the "Heizungskeller", it can be the lamp, and a "Heizlüfter" is better off.
    String.raw`heizung(?!s(?:raum|keller))|\bheating\b(?! room)|chauffage|riscaldamento`,
    // Whoever sleeps with one of these, and the pump of the heating or of the pond.
    String.raw`cpap|oxygen|respirator|ventilation machine|medical|beatmung|sauerstoff|medizin|respirateur|oxygène|ossigeno|\bpumps?\b|pumpen?\b|pompe?\b|pompa\b`,
  ].join("|"),
  "iu",
);
/** Whether something with this name has to run all the time. His AI mostly knows that by itself, and here the program makes sure of it. */
export const hasToRun = (name: string) => alwaysOn.test(name);
const heats = /heiz|heat|ofen|radiat|chauff|stuf[ae]|riscald/iu;
const running = groups(
  `freezer gefrierschrank gefriertruhe gefriergerät kühltruhe tiefkühler tiefkühltruhe tiefkühlschrank congélateur congelatore
  fridge refrigerator kühlschrank réfrigérateur frigo frigorifero | router routeur | aquarium acquario | heating heizung heizkörper radiator chauffage riscaldamento`,
);

const oneOf = (words: string) => new Set(words.split(/\s+/));
const off = oneOf(
  "off aus ab ausmachen ausschalten abschalten abstellen ausstellen éteins eteins éteignez éteindre coupe coupez couper spegni spegnere",
);
const on = oneOf(
  "on an ein anmachen anschalten einschalten anstellen allume allumez allumer accendi accendere",
);
/** What people say around it, and what changes nothing about it. So "not" isn't here, and neither is "light". */
const around = oneOf(
  `turn turning switch switching shut the my our this that of for to from at by me us want please can could would will you just now also too again hey hi ok okay yes
  mach mache machen schalt schalte schalten stell stelle stellen den dem des mein meine meinen unser unsere unseren am bei beim von vom zu zum zur auf mir uns ich will
  möchte bitte mal doch noch auch jetzt gleich sofort wieder kannst könntest würdest sie ihr hallo ja
  les des au aux dans en il te vous plaît plait peux pouvez tu maintenant aussi oui lo gli le di del della dello dei nel nella nello per favore puoi anche ora adesso sì`,
);
const article = new RegExp(`^(?:${articles}|d|l)$`, "u");
export const saysNoName = (word: string) => around.has(word) || article.test(word);
const plugWord = new RegExp(`(?:${plugs})$`, "iu");
const namesPlug = (words: readonly string[]) => words.some((word) => plugWord.test(word));
export const saysPlug = (name: string) => namesPlug(wordsIn(name));
/** These stand in the name of many plugs, so they don't say which one somebody means. */
const usual = new RegExp(`^(?:power|smart|main|room|${small})?$`, "iu");
/** What says which one it is. "Kellersteckdose" is the one in the "Keller". */
const ownWords = (words: readonly string[]) =>
  words.map((word) => word.replace(plugWord, "")).filter((word) => !usual.test(word));
const meanings = new Map(
  [...rooms, ...running].flatMap((group, index) => group.map((word) => [word, index] as const)),
);
/** "Küche" and "Küchen" are the same, and so are "Keller" and "cellar". "Machine" isn't "Mach". */
export const isSame = (one: string, other: string) =>
  one === other ||
  `${one}n` === other ||
  one === `${other}n` ||
  (meanings.has(one) && meanings.get(one) === meanings.get(other));
const isIn = (words: readonly string[], word: string) => words.some((one) => isSame(one, word));
export const saysOff = (text: string) => wordsIn(text).some((word) => off.has(word));
/** Whether `word` is a known room or place word in English, German, French, or Italian. */
export const isRoom = (word: string) => rooms.some((group) => group.includes(word));
/** Whether somebody talks about this room, also in another language. */
export const saysRoom = (sentence: string, room: string) => {
  const its = ownWords(wordsIn(room));
  return its.length > 0 && its.every((word) => isIn(wordsIn(sentence), word));
};

export type Named = Pick<Thing, "isUnclear" | "whole">;
const couldBe = ({ whole }: Pick<Thing, "whole">, words: readonly string[]) => {
  const own = ownWords(wordsIn(whole));
  return words.every((word) => isIn(own, word));
};
/** In "Utility room freezer", only the last word says what it is. The others are about the room. */
const saysWhatItIs = ({ whole }: Pick<Thing, "whole">, words: readonly string[]) => {
  const own = ownWords(wordsIn(whole));
  const its = own.filter(hasToRun);
  return (its.length ? its : own).every((word) => isIn(words, word));
};
// Not the one in "FRITZ!Box" or "2.OG".
export const between =
  /[,.;:!?–—](?![\p{L}\p{N}])|(?<!\p{L})(?:and|und|et|e|then|dann)(?![\p{L}\p{N}])/iu;
/**
 * Whether somebody has said themselves that exactly this plug goes on or off. One part of their sentence has to say all of it, and nothing else. "The
 * light in the cellar" isn't the plug there, "turn off the kitchen" can be the lamps, and "everything but the plug in the cellar" is the opposite. A word
 * that isn't in the lists above only leads to a question.
 */
export const isNamedIn = (
  sentence: string,
  isOn: boolean,
  thing: Named,
  others: readonly Pick<Thing, "whole">[],
) =>
  sentence.split(between).some((part) => {
    const words = wordsIn(part);
    const how = isOn ? on : off;
    const which = ownWords(words.filter((word) => !around.has(word) && !how.has(word)));
    return (
      words.some((word) => how.has(word)) &&
      (namesPlug(words) || (!thing.isUnclear && saysWhatItIs(thing, which))) &&
      couldBe(thing, which) &&
      !others.some((one) => couldBe(one, which))
    );
  });

const begins =
  /(?<!\p{L})(?:should|shall|do you|would you|want me|soll(?:en|te|ten)?|möchtest|möchten|willst|wollen|darf|dois|devrais|veux|voulez|devo|dovrei|vuoi|vuole)(?!\p{L})/iu;
// As he asks it: "Soll die auch ausgeschaltet werden?"
const asksOff =
  /^(?:off|aus|ab|(?:aus|ab)(?:ge)?(?:schalt|mach|stell|dreh)\p{L}*|[ée]tei(?:n|gn)\p{L}*|coup(?:e[rz]?|ée?s?)|spegn\p{L}*|spent[aeio])$/u;
const asksOn =
  /^(?:on|an|ein|(?:an|ein)(?:ge)?(?:schalt|mach)\p{L}*|an(?:ge)?stell\p{L}*|allum\p{L}*|accend\p{L}*|acces[aeio])$/u;
const saysTwo = oneOf("two both beide beiden zwei deux due entrambi entrambe");
const saysOne = oneOf("it ihn es");
/** "Should I turn one of them off?" doesn't say which one, so "one", "any" and "or" aren't here. */
const asking = oneOf(
  `${[...saysTwo].join(" ")} should shall do want would like it they them those these all as well anyway still so turned switched be devices plugs switches unnamed unclear
  soll sollen sollte sollten möchtest möchten willst wollen darf wir du er ihn es die diese diesen alle trotzdem ebenfalls werden dass geräte unklaren
  dois devrais je j ils elle elles veux voulez que qui quand même devo dovrei vuoi vuole che lo li tutti tutte comunque`,
);
/** What he says about one that he has left as it is. With any other word, it can be about something else, such as "the light in the cellar". */
const staying = oneOf(
  `is are was were has have may might could can must needs need be been still on off left stays stay remains remain kept keep run running power powering connected currently
  time continuously always only just ve ll something essential important device appliance appliances equipment
  ist sind war bleibt bleiben geblieben habe lasse lassen gelassen angelassen ausgelassen eingeschaltet ausgeschaltet an aus läuft laufen weiter weiterlaufen weiterhin
  nur vorerst immer durchgehend ständig dauernd sicherheitsgründen muss müssen könnte kann vielleicht möglicherweise vermutlich hängt hängen angeschlossen daran dort etwas wichtiges ein eine einen gerät normalerweise vorsichtshalber
  est sont reste restent encore allumé allumée allumés allumées éteint éteinte toujours laissé laissée ai doit fonctionner branché branchée
  è sono resta restano ancora acceso accesa accesi accese spento spenta sempre lasciato lasciata ho deve funzionare collegato`,
);
/** In "I left the freezer and the router on", the first part has one of these. */
const leaving = oneOf("left ve habe lasse");
/** Why he has left it like that. In the middle of a sentence, because "Da ist noch das Licht an" is no reason. */
const reasons =
  /(?<!\p{L})(?:because|since|in case|so (?:I|it|they)|which|weil|damit|falls|denn|deshalb|darum|deswegen|daher|da (?:unklar|nicht|ich|sie|er|es|daran|dort)|wegen|parce|puisque|car|perché|poiché)(?!\p{L})[^.;:!?–—]*/gu;
/**
 * Whether his last question was if exactly this plug should go on or off. `said` is what somebody has surely heard right before they answered. The question
 * has to name it. If it only says "it" or "them", then what comes right before that has to. Each word there has to be known, so it can't be about something
 * else. `others` are the ones that wait for an answer, too.
 */
export const isAskedIn = (
  said: string,
  isOn: boolean,
  thing: Named,
  others: readonly Named[],
): boolean => {
  const clauses = said.slice(0, Math.max(0, said.lastIndexOf("?"))).split(/(?<=[.!?;:–—])\s+/u);
  // In "The freezer is still on, should I turn it off?", it begins in the middle.
  const last = clauses.pop() ?? "";
  const from = Math.max(0, last.search(begins));
  const [before, asks] = [[...clauses, last.slice(0, from)].join(" "), last.slice(from)];
  const question = wordsIn(asks);
  const how = isOn ? asksOn : asksOff;
  if (!question.some((word) => how.test(word))) return false;

  const all = [thing, ...others];
  const isFine = (word: string) => around.has(word) || asking.has(word) || how.test(word);
  /** What can hang on such a one. */
  const isDanger = (word: string) => (isOn ? heats : alwaysOn).test(word);
  const isStaying = (word: string) => isFine(word) || staying.has(word) || isDanger(word);
  const isListed = (word: string) => isFine(word) || leaving.has(word);
  /** The one that this part names, or nothing if there's no name in it. False if it's about something else. */
  const namedIn = (part: string, isKnown: (word: string) => boolean) => {
    const words = wordsIn(part);
    const which = ownWords(words).filter(
      (word) => !isKnown(word) || (!isFine(word) && all.some((other) => couldBe(other, [word]))),
    );
    if (!which.length) {
      // With only one that waits, "the plug" is enough. But if he knows what it is, he has to say it.
      if (!others.length && thing.isUnclear && namesPlug(words)) return thing;
      return words.some(isDanger) ? false : undefined;
    }
    const [its, another] = all.filter((other) => couldBe(other, which));
    return its && !another && (its.isUnclear || saysWhatItIs(its, which)) ? its : false;
  };
  const asked = asks.split(between).map((part) => namedIn(part, isFine));
  if (asked.includes(false)) return false;
  if (asked.some(Boolean)) return asked.includes(thing);

  const named: Named[] = [];
  // "The TV is off, and the freezer and the router are still on": once one is named, only a list goes on before it.
  for (const part of before.replace(reasons, "").split(between).toReversed()) {
    const its = namedIn(part, named.length ? isListed : isStaying);
    if (its === false) break;
    if (its) named.push(its);
  }
  const hasWord = (words: ReadonlySet<string>) => question.some((word) => words.has(word));
  const count = hasWord(saysTwo) ? 2 : hasWord(saysOne) ? 1 : named.length;
  return named.length === count && named.includes(thing);
};

const agrees = oneOf(
  `yes yeah yep sure please ok okay do go ahead exactly right fine course both all everything ja jo jep klar gerne gern bitte genau natürlich passt tu beide alle alles oui
  ouais volontiers accord tous toutes tout sì certo tutti tutte tutto`,
);
/** What people say with a yes. */
const beside = oneOf(
  `oh ah um uh hm hmm well so then it that them they those these one ones is be thanks thank great good äh ähm ach na also dann es ist soll sollen danke dankeschön super
  gut prima euh merci bien grazie bene`,
);
const onlyThis = oneOf("only just nur bloss lediglich seulement uniquement solo soltanto");
/**
 * Whether these words are a yes to such a question, and nothing else. "Yes, but not the one in the cellar" isn't, and neither is one that names another
 * plug. As above, a word that isn't in the lists leads to a question.
 */
export const isYes = (sentence: string, isOn: boolean, { whole }: Pick<Thing, "whole">) => {
  const own = ownWords(wordsIn(whole));
  const words = ownWords(wordsIn(sentence));
  const isIts = (word: string) => own.some((one) => isSame(one, word));
  const saysYes = (word: string) => agrees.has(word) || (isOn ? on : off).has(word);
  const isFine = (word: string) => saysYes(word) || around.has(word) || beside.has(word);
  if (words.some((word) => onlyThis.has(word)))
    return (
      words.some(isIts) && words.every((one) => isFine(one) || isIts(one) || onlyThis.has(one))
    );
  return (
    words.some((word) => saysYes(word) || isIts(word)) &&
    words.every((word) => isFine(word) || isIts(word))
  );
};
