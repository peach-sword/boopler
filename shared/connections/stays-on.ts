import { stays as staysAsItIs } from "./devices/doors.ts";
import { askedUnclearly, leftAlone } from "./devices/plans.ts";
import {
  between,
  hasToRun,
  isAskedIn,
  isNamedIn,
  isYes,
  saysLight,
  saysNothing,
  saysOff,
  saysPlug,
  saysRoom,
  type Named,
} from "./devices/plugs.ts";
import {
  canYou,
  isCalled,
  isShut,
  listOf,
  plain,
  thingsIn,
  toolCalled,
  type Args,
  type Thing,
} from "./home-assistant.ts";
import type { Ability, Answer, LastAsked } from "./service.ts";

/** An order in parts, without what stays on. */
export type Parts = {
  /** Whatever could go off with it is off already. */
  readonly isDone?: boolean;
  readonly parts: readonly { readonly args: Args; readonly names: string }[];
  /** What stays as it is, and why, in words for his AI. */
  readonly left: readonly { readonly name: string; readonly problem: string }[];
  /** What he wants a yes for. */
  readonly questions: readonly string[];
};

/** What goes off with everything. To a lock, "off" means open, and to a blind shut. So these need an order of their own. */
const goesOff = new Set([
  "climate",
  "fan",
  "humidifier",
  "input_boolean",
  "light",
  "media_player",
  "switch",
  "water_heater",
]);
const isPart = (one: Thing) => goesOff.has(plain(one.domain)) && !isShut(one);
/** Home Assistant shows a Hue plug as a lamp, and only its name can tell, such as "Hue smart plug 1". */
const isPlug = ({ domain, names }: Thing) =>
  /^(?:input_boolean|switch)$/.test(plain(domain)) ||
  (plain(domain) === "light" && saysPlug(String(names)));
/** With one of these, it's an air conditioner. */
const cools = new Set(["cool", "dry", "fan_only"]);
const isHeating = ({ domain, state }: Thing) =>
  plain(domain) === "climate" && !cools.has(plain(state));
/** Hot water, too. But "the heating" doesn't mean that, so it waits for its own name. */
const isWarm = (one: Thing) => plain(one.domain) === "water_heater" || isHeating(one);
/** What somebody could regret. For a lamp, "Freezer" counts, too, but not "Aquarium light". */
const hasToStay = (one: Thing) => {
  const names = String(one.names);
  if (isPlug(one)) return hasToRun(names) || saysNothing(names);
  return isWarm(one) || (hasToRun(names) && !saysLight(names));
};

const firstOf = (names: unknown) => String(names).split(", ")[0]!;
const allOf = (these: readonly Thing[]) => these.map(({ names }) => firstOf(names)).join(", ");
const domainsOf = (these: readonly Thing[]) => [
  ...new Set(these.map(({ domain }) => plain(domain))),
];
/** As somebody would say it, with its room. It can have several names, and a thermostat is also only "the heating". */
const callsOf = (one: Thing): readonly Named[] => {
  const room = ` (${String(one.areas ?? "")})`;
  const its = String(one.names)
    .split(", ")
    .flatMap((name) =>
      (isWarm(one) ? [name, name + room] : [name + room]).map((whole) => ({
        whole,
        isUnclear: saysNothing(name),
      })),
    );
  return isHeating(one) ? [...its, { whole: `heating${room}`, isUnclear: false }] : its;
};
/** Not a "heat lamp", a "water heater", a "Heizlüfter" or the "Heizungskeller". */
const heating =
  /(?<!\p{L})heat(?:ing)?(?!\p{L}| (?:lamp|room))|heizung(?!s(?:raum|keller))|heizkörper|radiat|thermostat|chauff|riscald/iu;
/** "Everything except the freezer and the heating" and "leave the heating on". The words for doors know "not the heating". */
const spares =
  /\b(?:except(?:ion)?|besides|but|without|ohne|ausnahme|leave|keep|lass(?:en|t)?|bis auf|sauf|laisse[rz]?|tranne|eccetto|lascia(?:re)?)\b|au(?:ss|ß)er\b/iu;
const everything = /\b(?:everything|alles|tout|tutto)\b/iu;
const including = /\b(?:including|inklusive|samt)\b/iu;
/** "Is the heating off?" isn't one, but "Can you turn it off?" is. */
const isOrder = (said: string) => !said.includes("?") || canYou.test(said);
const roomsOf = ({ areas }: Thing) => (areas ? String(areas).split(", ") : []);
/**
 * Whether somebody wants this heating off, in any words. For a freezer, this isn't enough. But "dreh die Heizung ab" and "turn off the lights and the
 * heating" shouldn't lead to a question, so here, it counts if the order of his AI is about the heating as well. "Set the heating to 18 degrees and turn
 * everything off" has the word in it, too. So one part of the sentence has to say "off" with it, or nothing but its name, which is also the answer to "Which
 * heating do you mean?" With a room in the sentence, it's only the one in there.
 */
const saysHeating = (sentence: string, one: Thing, things: readonly Thing[]) => {
  const rooms = [...new Set(things.flatMap(roomsOf))];
  const isItsRoom = (text: string) => {
    const isSaid = (room: string) => saysRoom(text, room);
    return roomsOf(one).some(isSaid) || !rooms.some(isSaid);
  };
  const isIts = (part: string) =>
    isItsRoom(part) &&
    ((heating.test(part) && saysOff(part) && (!everything.test(part) || including.test(part))) ||
      callsOf(one).some((its) => isNamedIn(`off ${part.replace(including, "")}`, false, its, [])));
  return (
    !spares.test(sentence) &&
    !staysAsItIs.test(sentence) &&
    isItsRoom(sentence) &&
    sentence
      .split(/(?<=[.!?])\s+/u)
      .filter(isOrder)
      .flatMap((said) => said.split(between))
      .some(isIts)
  );
};
const keyOf = ({ names }: Thing) => JSON.stringify(["off", String(names)]);

/** Whether a person means exactly this one: they've named it, or have said yes to his question about it. If not, it says why it stays on, for his AI. */
const whyLeft = (
  one: Thing,
  things: readonly Thing[],
  sentence: string,
  before: ReturnType<LastAsked>,
) => {
  // "The heating" is about each of them.
  const but = (these: readonly Thing[]) =>
    isHeating(one) ? [] : these.filter((other) => other !== one).flatMap(callsOf);
  const calls = callsOf(one);
  if (calls.some((its) => isNamedIn(sentence, false, its, but(things.filter(isPlug)))))
    return undefined;
  const waiting = things.filter((other) => before?.questions.includes(keyOf(other)));
  if (before?.state !== "answered" || !waiting.includes(one))
    return leftAlone(
      isWarm(one) ? "heating" : String(one.names),
      false,
      "But if they've said that it should stay on, don't ask, and only say that it does. Once they've said yes, call this again for it, by its name",
    );
  const heard = calls.filter((its) => isAskedIn(before.heard ?? "", false, its, but(waiting)));
  if (!heard.length)
    return askedUnclearly(isHeating(one) ? "the heating" : firstOf(one.names), false);
  return heard.some((its) => isYes(sentence, false, its))
    ? undefined
    : "it stays on, because they haven't said yes to that. Only ask them again if it isn't clear what they want";
};

/** To a lock, "off" means open. So this doesn't say "call this again". */
const ofItsOwn =
  "did the user name one of these in their last sentence? Then make a call of its own for it right now. If not, they stay as they are, because they aren't a part of everything";
/** What goes out instead of this order. Nothing if it can go out as it is. */
const without = (
  args: Args,
  things: readonly Thing[],
  sentence: string,
  before: ReturnType<LastAsked>,
): Parts | undefined => {
  const [domains = [], kinds = [], areas = [], [called] = []] = [
    args.domain,
    args.device_class,
    args.area,
    args.name,
  ].map(listOf);
  // "all" isn't a name there, but everything that fits the rest of the order. If there's no rest, Home Assistant refuses it.
  const name = called === "all" ? undefined : called;
  if (![...domains, ...kinds, ...areas, name, args.floor].some(Boolean)) return undefined;
  const isThere = ({ areas: its }: Thing) =>
    !areas.length || areas.some((area) => isCalled(its, area));
  const all = things.filter(
    ({ areas: its, attributes, domain, names }) =>
      (!domains.length || domains.includes(plain(domain))) &&
      (!kinds.length || kinds.includes(plain(attributes?.device_class))) &&
      isThere({ areas: its }) &&
      (!name || isCalled(names, name)),
  );
  // Home Assistant also takes its own inner names, such as `switch.freezer`, and nobody here knows which one that is.
  if (!things.some(isThere) || (!all.length && goesOff.has(name?.split(".")[0] ?? "")))
    return {
      parts: [],
      left: [
        {
          name: String(args.name ?? args.area),
          problem:
            "nothing has happened, because nothing here is called like that. Make this call again with the exact names of the thing and its room, maybe in another language",
        },
      ],
      questions: [],
    };
  const on = all.filter((one) => isPart(one) && !/^(?:off|unavailable)$/.test(plain(one.state)));
  const isMeant = (one: Thing) =>
    isHeating(one) &&
    (name !== undefined || domains.includes(plain(one.domain))) &&
    saysHeating(sentence, one, things);
  const why = new Map(
    on
      .filter((one) => hasToStay(one) && !isMeant(one))
      .flatMap((one) => {
        const its = whyLeft(one, things, sentence, before);
        return its ? [[one, its] as const] : [];
      }),
  );
  const stays = [...why.keys()];
  // "Close the blinds" and "turn off the heating" are orders of their own. Everything else without a name means everything, also if the lamps are off already.
  const isOnlyFor = (kind: RegExp) =>
    domains.length > 0 && domains.every((domain) => kind.test(domain));
  const isForBlinds = isOnlyFor(/^cover$/) || (kinds.length > 0 && !all.some(isPart));
  const others =
    name || isForBlinds
      ? []
      : all.filter((one) => !isPart(one) && (isShut(one) || plain(one.domain) === "cover"));
  const apart = [...stays, ...others];
  // With nothing else in there, `checkedOrder` says it for a door.
  if (!apart.length || (!on.length && others.every(isShut))) return undefined;

  // It doesn't mean the heating, the blinds and the doors either, and nobody wants a question about them every evening.
  const isForHeating = name !== undefined || isOnlyFor(/^(?:climate|water_heater)$/);
  const quiet = [...(isForHeating ? [] : stays.filter(isWarm)), ...others];
  const asked = stays.filter((one) => !quiet.includes(one));

  // Whole kinds go out in one order. Where something of a kind stays, each other one gets its own.
  const rest = on.filter((one) => !stays.includes(one));
  const split = domainsOf(apart);
  const whole = rest.filter(({ domain }) => !split.includes(plain(domain)));
  const single = rest.filter((one) => !whole.includes(one));
  return {
    isDone: !name && !rest.length,
    parts: [
      ...(whole.length
        ? [{ args: { ...args, domain: domainsOf(whole) }, names: allOf(whole) }]
        : []),
      ...single.map((one) => ({
        args: {
          // Two can have the same name in different rooms.
          ...(one.areas ? { area: firstOf(one.areas) } : {}),
          ...args,
          name: firstOf(one.names),
          domain: domainsOf([one]),
        },
        names: firstOf(one.names),
      })),
    ],
    left: [
      ...asked.map((one) => ({ name: firstOf(one.names), problem: why.get(one)! })),
      ...(quiet.length ? [{ name: allOf(quiet), problem: ofItsOwn }] : []),
    ],
    questions: asked.map(keyOf),
  };
};

/**
 * "Turn everything off" doesn't mean the freezer. In Home Assistant, one order can take a whole room, and nothing can be left out of it. So it goes out in
 * parts, without what has to stay on, and his AI hears why. The rule is the one for our own devices, see "Turn everything off" in SHELLY.md. It knows nothing
 * about doors, because each part goes through `checkedOrder`, like every other order.
 */
export const inParts = async (
  ability: Ability,
  args: Args,
  {
    abilities,
    ask,
    lastAsked,
    said,
  }: {
    readonly abilities: readonly Ability[];
    readonly ask: (tool: string) => Promise<Answer>;
    readonly lastAsked?: LastAsked | undefined;
    readonly said: () => Promise<string>;
  },
): Promise<Parts | undefined> => {
  const look = toolCalled(abilities, "GetLiveContext");
  if (!look || !ability.name.endsWith("HassTurnOff")) return undefined;
  const answer = await ask(look.name);
  // If it doesn't say that, `checkedOrder` comes next, and nothing goes out.
  const text = answer.content.map((part) => ("text" in part ? part.text : "")).join("\n");
  const things = answer.isError ? undefined : thingsIn(text);
  return things && without(args, things, await said(), lastAsked?.());
};

const mostAtOnce = 5;
/** Sends the parts, and says what went off, and what didn't, in the same form as for our own devices. */
export const sendParts = async (
  { isDone = false, left, parts, questions }: Parts,
  send: (args: Args) => Promise<Pick<Answer, "isError">>,
) => {
  const [done, failed]: [string[], string[]] = [[], []];
  for (let at = 0; at < parts.length; at += mostAtOnce)
    await Promise.all(
      parts.slice(at, at + mostAtOnce).map(async ({ args, names }) => {
        const { isError } = await send(args);
        (isError ? failed : done).push(names);
      }),
    );
  // It can be on another floor, and Home Assistant doesn't say that beforehand. But if nothing went off, his AI may have meant a room.
  const isFloor = parts.some(({ args }) => args.floor);
  const problem = isFloor
    ? "nothing has happened. Maybe there's no such floor. For a room, use area"
    : "couldn't do that";
  const isSaid = failed.length > 0 && !(isFloor && done.length);
  const problems = [...left, ...(isSaid ? [{ name: failed.join(", "), problem }] : [])];
  return {
    isDone: isDone || done.length > 0,
    text: JSON.stringify({
      done,
      ...(isDone ? { note: "everything else there is off already" } : {}),
      ...(problems.length ? { problems } : {}),
    }),
    ...(questions.length ? { questions } : {}),
  };
};
