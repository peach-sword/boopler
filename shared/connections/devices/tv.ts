import type { Node } from "./program.ts";
import { command, partOf, type ByWord, type Plan, type Step, type Wish } from "./steps.ts";
import { showsOf, speakerOf, type Thing } from "./things.ts";

// The keys of a remote control have the same numbers for every maker, because HDMI needs them, too.
const keys: ByWord<number> = { louder: 0x41, quieter: 0x42, mute: 0x43, unmute: 0x43 };
/** Five of a hundred. One hears it, and nobody jumps. */
const louderBy = 13;
/** For a TV that only knows louder and quieter. */
const presses = 3;
/** A TV can have hundreds of channels. The usual ones are at the top. */
const mostNamed = 150;
const onlySteps = "it only gets louder or quieter, so use do";

const plain = (name: string) =>
  name
    .toLowerCase()
    .replaceAll("+", "plus")
    .replace(/[^\p{L}\p{N}]+/gu, "");
/** People say "HDMI1", "Disney Plus" or "SRF 1", and the TV has "HDMI 1", "Disney+" and "SRF 1 HD". Some say "channel 5", or only "5". */
const closeTo = <T extends { readonly name: string; readonly number: string }>(
  all: readonly T[],
  show: string,
) => {
  const wanted = plain(show);
  const [, number] = /^(?:channel|kanal|programm|sender)?(\d{1,4})$/.exec(wanted) ?? [];
  // An input and an app can have the same name, and then they're the same thing.
  const same = all.filter((one) => plain(one.name) === wanted).slice(0, 1);
  const numbered = all.filter((one) => one.number !== "" && one.number === number);
  const near = all.filter((one) => wanted !== "" && plain(one.name).includes(wanted));
  return [same, numbered, near].find((found) => found.length) ?? [];
};
const wordsOf = (name: string) => name.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
/** Whoever says "SRF 2" means "SRF zwei HD", so what has a word in common comes first. */
const nearest = <T extends { readonly name: string }>(all: readonly T[], name: string) => {
  const wanted = new Set(wordsOf(name));
  const inCommon = (one: T) => wordsOf(one.name).filter((word) => wanted.has(word)).length;
  return all.toSorted((one, other) => inCommon(other) - inCommon(one));
};
const listed = (all: readonly { readonly name: string }[]) =>
  all
    .slice(0, mostNamed)
    .map(({ name }) => name)
    .join(", ");

const toShow = (show: string, node: Node, part: number): Plan => {
  const all = showsOf(node, part);
  if (!all.length) return { why: "nobody can choose from here what it shows" };
  const [first, ...others] = closeTo(all, show);
  if (!first)
    return {
      why: `it has nothing with the name "${show}". If the user means one of these, call this again with its name right now, without asking: ${listed(nearest(all, show))}`,
    };
  if (others.some(({ name }) => name !== first.name))
    return { why: `${show} can be ${listed([first, ...others])}. Call it again with one of them` };
  return {
    steps: [
      first.channel
        ? command(1284, "ChangeChannelByNumber", first.channel)
        : command(1287, "SelectInput", { index: first.input }),
    ],
  };
};

const toSound = ({ do: what, volume }: Wish, node: Node, thing: Thing): Plan => {
  const isSilence = what === "mute" || what === "unmute";
  if (volume === undefined && !isSilence && what !== "louder" && what !== "quieter")
    return { steps: [] };
  const speaker = speakerOf(node, thing);
  if (speaker === undefined) {
    if (!partOf(node, thing.part).takes(1289, 0))
      return { why: "nobody can change how loud it is" };
    if (volume !== undefined) return { why: onlySteps };
    const press = command(1289, "SendKey", { keyCode: what && keys[what] });
    return { steps: Array.from({ length: isSilence ? 1 : presses }, () => press) };
  }
  // It's a part of its own. "On" means that one hears it.
  const its =
    (step: Step): Step =>
    () =>
      step(speaker);
  if (isSilence) return { steps: [its(command(6, what === "mute" ? "Off" : "On"))] };
  // With a loudspeaker of its own, a TV doesn't know how loud that is.
  if (volume !== undefined && partOf(node, speaker).number("8/0") === undefined)
    return { why: onlySteps };
  const atOnce = { transitionTime: 0, optionsMask: 0, optionsOverride: 0 };
  const level = Math.round(Math.min(100, Math.max(0, volume ?? 0)) * 2.54);
  const change =
    volume === undefined
      ? command(8, "Step", { ...atOnce, stepMode: what === "louder" ? 0 : 1, stepSize: louderBy })
      : command(8, "MoveToLevel", { ...atOnce, level });
  // Whoever wants it louder wants to hear it.
  const isSilent = partOf(node, speaker).at("6/0") === false;
  const hears = isSilent && (what === "louder" || level > 0) ? [its(command(6, "On"))] : [];
  return { steps: [...hears, its(change)] };
};

const plays: ByWord<readonly [name: string, number: number]> = {
  resume: ["Play", 0],
  start: ["Play", 0],
  pause: ["Pause", 1],
  stop: ["Stop", 2],
};
const toPlay = ({ do: what }: Wish, node: Node, part: number): Plan => {
  const its = what && plays[what];
  if (!its) return { steps: [] };
  const [name, number] = its;
  return partOf(node, part).takes(1286, number)
    ? { steps: [command(1286, name)] }
    : { why: `nobody can ${what} it from here` };
};

/** One word brings all of it back, so he does it at once. */
export const planForTv = (wish: Wish, node: Node, thing: Thing): Plan => {
  const { isOn, show } = wish;
  if (isOn === false) return { steps: [command(6, "Off")] };
  const { at, takes } = partOf(node, thing.part);
  const isOff = at("6/0") === false;
  // Some say that they only take "off".
  const goesOn = at("6/65529") === undefined || takes(6, 1);
  // Whoever wants to see something wants it on.
  if (isOff && !isOn && show === undefined) return { why: "it's off" };
  if (isOff && !goesOn) return { why: "it's off, and only its own remote turns it on" };
  const plans = [
    { steps: goesOn && (isOn || isOff) ? [command(6, "On")] : [] },
    ...(show === undefined ? [] : [toShow(show, node, thing.part)]),
    toSound(wish, node, thing),
    toPlay(wish, node, thing.part),
  ];
  const problem = plans.find((plan) => "why" in plan);
  if (problem) return problem;
  const steps = plans.flatMap((plan) => ("steps" in plan ? plan.steps : []));
  return steps.length ? { steps } : { why: "for a TV, isOn, show, volume or do says what" };
};
