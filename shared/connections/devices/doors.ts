import { between, isSame, saysNoName, wordsIn } from "./plugs.ts";

/**
 * He listens to everybody who's near, also through an open window, so "Open the garage" can come from the street. People decide themselves what he can
 * do (29 December 2026): what opens a door, a gate or a garage is off until somebody allows exactly that one in the list of their Shellys, and the
 * page says why. Then he only moves it if somebody names it. With a code, that only works for what moves like blinds. He only looks at the others,
 * because there's no place yet where somebody could allow it, see `plans.ts`.
 */

// "Seitentor", "Haustor" and "Einfahrtstor", but not "Motor", "Schaltaktor" or "Transistor": other letters stand before the end of those, from Latin.
const anyTor = String.raw`(?:[defghlmnrtz]|rk|[b-df-hj-np-z]s)tor\b`;
// In English and the languages of Switzerland. Most openers go off by themselves, and he recognizes those in every language.
const words = "doors?|gates?|locks?|latch|buzzer|barrier|tore?|pforte|schranke";
const romance = "portes?|portail|portillon|serrure|barrière|porta|portone|cancello|serratura";
const doors = new RegExp(
  [
    String.raw`\b(?:${words})\b`,
    // The whole word, because `goesOn` looks at where it begins.
    String.raw`(?<!\p{L})\p{L}*(?:${anyTor}|(?:garagen|garten|hof|einfahrts?|schiebe|roll|dreh|hinter|haupt)tore\b)`,
    String.raw`(?<!\p{L})\p{L}*(?:schloss|pforte|schranke|tür(?:en?|öffner|summer)?)\b`,
    String.raw`\b(?:${romance})\b`,
  ].join("|"),
  "iu",
);
const others = new RegExp(
  [
    String.raw`licht|light|lamp|leucht|lumi|éclair|\bluc[ei]\b|\bled\b|spots?\b|strahler`,
    String.raw`klingel|bell\b|sonnette|kamera|camera|heiz|heat|lüft|\bfan\b|steckdose|socket|outlet|plug|prise|presa`,
  ].join("|"),
  "iu",
);
/**
 * Whether a switch with this name opens something, such as "Gartentor" or "Garage door", but not "Garage door light". Only "Garage" is mostly the light
 * in there, because an opener for a garage goes off by itself, and he recognizes it by that.
 */
export const opens = (name: string) => doors.test(name) && !others.test(name);
/** The same for a motor that says it moves blinds. A garage door can say that, too, and only its name tells. So here, "Garage" alone counts as well. */
export const opensAsBlinds = (name: string) => opens(name) || /garage/iu.test(name);

/** "Garage" is also in "Garagentor", and "gate" in "gates". */
const isLike = (one: string, other: string) => {
  const [short, long] = one.length < other.length ? [one, other] : [other, one];
  return isSame(one, other) || (short.length > 3 && long.startsWith(short));
};
const isIn = (all: readonly string[], word: string) => all.some((one) => isLike(one, word));
/** Only that it's a door, and not which one. */
const anyDoor = new RegExp(`^(?:${words}|${romance}|tür)$`, "u");
// "Open" doesn't mean the "Gate opener".
const moves = /^(?:open|öffne|ouvr|apri)/u;
/**
 * "Keep the gate closed", "lass das Tor offen" and "don't open the gate" name a door that should stay as it is, and a press can do the opposite. "Open it
 * so I can leave" and "lass den Paketboten rein" don't say that. His AI alone pressed it far too often, see `SHELLY.md`. If this is wrong, he only asks.
 */
export const stays = new RegExp(
  [
    String.raw`n[’']t\b|\b(?:not|never|nobody|nicht|nie|niemand\p{L}*|kein\p{L}*|pas|jamais|personne|non|mai|nessuno)\b`,
    String.raw`\b(?:stays?|remains?|bleib\p{L}*|reste[rnt]*|resta(?:re)?|riman\p{L}*)\b`,
    String.raw`\b(?:keep|kept|leave|left|lass|lasst|laisse[rz]?|lasciare?|lascia)\b.*\b(?:open|closed|shut|alone|zu|auf|offen|geschlossen|fermée?|ouverte?|chius[ao]|apert[ao])(?!\p{L})`,
    String.raw`\b(?:zu|auf|offen|geschlossen) ?lassen\b`,
  ].join("|"),
  "iu",
);
/**
 * In "lass das Tor zu und die Garage offen", what comes after the "und" has no verb of its own, so it's still the same wish. In "lass das Tor zu und mach
 * die Garage auf", it's a new one.
 */
const goesOn = new RegExp(
  String.raw`(?<!\p{L})(?:and|und|et|e)\s+(?=(?:(?:also|auch|aussi|anche)\s+)?(?:(?:the|my|our|das|die|der|den|mein\p{L}*|unser\p{L}*|le|la|les|notre|il|lo|gli)(?!\p{L})|l[’']|garage|${doors.source}))`,
  "gu",
);
/** Whether these words mean this door, and not that one. They have to say something that's only in its name, or all of its name. */
const isRather = (said: readonly string[], name: string, other: string) => {
  const [its, theirs] = [name, other].map((one) =>
    wordsIn(one).filter((word) => !saysNoName(word)),
  ) as [string[], string[]];
  // "Garagentor" is that one, and not the "Garage".
  const isWhole = (all: readonly string[]) =>
    all.every((word) => said.some((one) => isSame(one, word)));
  // "The garage door" is the "Garage", also if there's a "Front door".
  if (said.some((word) => !anyDoor.test(word) && isIn(theirs, word) && !isIn(its, word)))
    return false;
  return (
    said.some((word) => isIn(its, word) && !isIn(theirs, word)) ||
    (isWhole(its) && !isWhole(theirs))
  );
};
const clausesIn = (sentence: string) =>
  sentence.toLowerCase().replaceAll(goesOn, "+ ").split(between);
/** What somebody wants to have moved. "Open the gate and the front door" is one wish with two pieces. "Keep it closed" and "don't open it" aren't in here. */
export const wishesIn = (sentence: string): readonly (readonly string[])[] =>
  clausesIn(sentence)
    .filter((wish) => !stays.test(wish))
    .map((wish) => wish.split("+"));
const matchesDoor = (parts: readonly string[], name: string, rest: readonly string[]) => {
  const said = parts.join(", ");
  const own = name.toLowerCase().split(/[^\p{L}\p{N}]+/u);
  const isAboutDoors =
    doors.test(said) ||
    said.includes("garage") ||
    own.some((word) => word.length > 3 && said.includes(word));
  if (!isAboutDoors || !rest.length) return isAboutDoors;
  return parts.some((part) => {
    // "Turn off the driveway light and open the side gate."
    if (others.test(part) && !others.test(name)) return false;
    const its = wordsIn(part).filter((word) => !saysNoName(word) && !moves.test(word));
    return rest.every((other) => isRather(its, name, other));
  });
};
/**
 * Whether somebody has said themselves that this door should move. "Turn everything off", "open everything" and "keep it closed" don't. If there are other
 * doors at home, also some that he may not open, one part of the sentence has to mean this one and none of those: "Open the side gate" isn't the one in the
 * driveway.
 */
export const namesDoor = (sentence: string, name: string, rest: readonly string[] = []) =>
  matchesDoor(wishesIn(sentence).flat(), name, rest);

const allOfIt =
  /\b(?:everything|anything|nothing|all|alles|nichts|alle|tout|rien|tutto|niente|other|others|andere[ns]?|autres?|altr[oiae])\b/iu;
// Inside a hold clause, join coordinated references ("keep the driveway gate and the side one closed",
// "keep the north gate and south gate closed", "don't open the driveway gate or the side one")
// so every door stays in the same hold clause without merging a new action ("open the front door and leave the gate closed").
const notVerb = String.raw`(?!don[’']t\b|do\b|keep\b|kept\b|leave\b|left\b|open(?:ed)?\b|close\b|shut\b|lock\b|unlock\b|turn\b|switch\b|press\b|push\b|stop\b|make\b|let\b|mach\p{L}*\b|lass\p{L}*\b|bleib\p{L}*\b|öffne\p{L}*\b|schliess\p{L}*\b|sperr\p{L}*\b|fahr\p{L}*\b|schalt\p{L}*\b|stell\p{L}*\b|ouvre\p{L}*\b|ferme\p{L}*\b|laisse\p{L}*\b|apri\p{L}*\b|chiudi\p{L}*\b|lascia\p{L}*\b)`;
const holdJoin = new RegExp(
  String.raw`(?<!\p{L})(?:and|und|et|e|or|oder|ou|o)\s+(?=${notVerb}(?:(?:also|auch|aussi|anche)\s+)?(?:(?:the|my|our|das|die|der|den|mein\p{L}*|unser\p{L}*|le|la|les|notre|il|lo|gli)(?!\p{L})|l[’']|(?:[\p{L}\p{N}’']+\s+){0,2}(?:garage|ones?\b|${doors.source})))`,
  "gu",
);
/** Keeps coordinated doors in one piece ("blinds and exterior doors", "driveway gate and the side one") without merging a new action clause. */
export const joinDoors = (sentence: string) => sentence.toLowerCase().replaceAll(holdJoin, "+ ");
const startsWithNoVerb = new RegExp(String.raw`^\s*${notVerb}`, "u");
const holdStart = /\b(?:keep|kept|leave|left|lass|lasst|laisse[rz]?|lasciare?|lascia)\b/iu;
const holdEnd =
  /\b(?:open|closed|shut|alone|zu|auf|offen|geschlossen|fermée?|ouverte?|chius[ao]|apert[ao])(?!\p{L})/iu;
/** Rejoin a comma-separated list inside one hold ("keep the driveway gate, the side one, and the back one closed"). */
const holdClausesIn = (sentence: string) => {
  const raw = joinDoors(sentence)
    .split(between)
    .filter((clause) => /\p{L}|\p{N}/u.test(clause));
  const merged: string[] = [];
  for (let at = 0; at < raw.length; at += 1) {
    const start = raw[at]!;
    if (holdStart.test(start) && !stays.test(start)) {
      let end = -1;
      for (let next = at + 1; next < raw.length; next += 1) {
        if (holdEnd.test(raw[next]!)) {
          end = next;
          break;
        }
        if (!startsWithNoVerb.test(raw[next]!)) break;
      }
      if (end !== -1) {
        merged.push(raw.slice(at, end + 1).join(" + "));
        at = end;
        continue;
      }
    }
    merged.push(start);
  }
  return merged;
};
/** Whether an anaphoric coordinated part (such as "the red one" after "the driveway gate") refers to `name`. */
const namesInHold = (part: string, name: string, hasDoor: boolean) => {
  if (matchesDoor([part], name, [])) return true;
  if (!hasDoor) return false;
  const said = wordsIn(part);
  return wordsIn(name).some(
    (word) => !saysNoName(word) && !anyDoor.test(word) && said.some((one) => isLike(one, word)),
  );
};
/**
 * Whether somebody said that this door (or everything) should stay as it is, such as "Keep the gate closed", "Don't open the garage",
 * or "Turn off the lights, keep the driveway gate and the side one closed". Even at "without-asking", he never pulses or moves a door against that.
 */
export const keptAsIs = (
  sentence: string,
  name: string | readonly string[],
  rest: readonly string[] = [],
) => {
  const names = (Array.isArray(name) ? name : [name]).map((one) => one.trim()).filter(Boolean);
  if (!names.length) return false;
  const clauses = holdClausesIn(sentence);
  const held = clauses.filter((clause) => stays.test(clause));
  if (!held.length) return false;
  if (held.length === clauses.length) return true;
  const heldParts = held.flatMap((clause) => {
    const hasDoor = doors.test(clause) || clause.includes("garage");
    return clause
      .split("+")
      .filter((part) => !others.test(part) || names.some((one) => others.test(one)))
      .map((part) => ({ part, hasDoor }));
  });
  if (!heldParts.length) return false;
  if (
    heldParts.some(
      ({ hasDoor, part }) =>
        names.some((one) => namesInHold(part, one, hasDoor)) &&
        !rest.some((other) => matchesDoor([part], other, names)),
    )
  )
    return true;
  if (names.some((one) => namesDoor(sentence, one, rest))) return false;
  return heldParts.some(({ part }) => allOfIt.test(part));
};
