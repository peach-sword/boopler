import { shortName, type ModelOnDisk, type OnDisk } from "./files.ts";
import type { Found } from "./find.ts";
import type { FoundAi } from "./found.ts";
import type { TheirModel } from "./own.ts";
import { isQuickWith, type Chip, type Weight } from "./speed.ts";

// Everything that somebody already has, in one list, and the one that he suggests. Whoever has local AI has already picked something, so he
// goes with that. His own one is for people who have nothing yet, or whose AI can't do it.

/** An AI that somebody already has. */
export type AiHere = {
  readonly id: string;
  /** What people call it, and the program that it belongs to. */
  readonly name: string;
  readonly program: string;
  readonly weight?: Weight;
  /** It's in memory already, so nobody waits for it. */
  readonly isLoaded: boolean;
  /** By its own words, it runs its models itself. So whoever has it uses local AI already. */
  readonly runsThem: boolean;
  /** LM Studio can also use another computer of the same person. */
  readonly canLink: boolean;
  /** Either its program runs it, or our own llama.cpp does, right where its file is. */
  readonly its: FoundAi | Omit<TheirModel, "name">;
};

/**
 * Whether whatever somebody says to it is sure to stay on this computer: our own server runs its file, or it's Ollama, and he checks that for every
 * request. Nothing else decides about that.
 */
export const staysHere = (its: AiHere["its"]) => "at" in its || its.isProven;
/** The same one at the end of a tunnel is another one, so nobody goes on with it without knowing. */
export const idFor = (its: AiHere["its"]) =>
  "at" in its ? its.at : [its.url, its.model, ...(its.isProven ? [] : ["?"])].join(" ");

/** How an AI did here in our small test, see `try-out.ts`. One that couldn't even start did nothing right. */
export type Tried = { readonly right: number; readonly all: number; readonly isSlow: boolean };

/** Larger ones mostly make fewer mistakes, so they come first. */
const largestFirst = <T extends { readonly bytes?: number }>(all: readonly T[]) =>
  all.toSorted((one, other) => (other.bytes ?? 0) - (one.bytes ?? 0));
const isSame = (one: string, other: string) => one.toLowerCase() === other.toLowerCase();
/** The same one as our own large one. It did everything right in our long test, and that was with our long instructions. */
const isOurLarge = ({ architecture, experts }: ModelOnDisk) =>
  architecture === "gemma4" && experts !== undefined;

/** What runs already comes first. Whoever has the program open gets its models from there, and not a second time from the disk. */
export const aisHere = (
  programs: readonly Found[],
  files: readonly ModelOnDisk[],
): readonly AiHere[] => {
  const running = programs.flatMap(
    ({ isProven, kind, models, name: program = "", runsThem, url }) =>
      largestFirst(models)
        .filter(({ canUseTools }) => canUseTools !== false)
        .map(({ bytes, contextTokens, experts, id: model, isLoaded, name }): AiHere => {
          const its = { kind, url, model, isProven, ...(contextTokens ? { contextTokens } : {}) };
          return {
            id: idFor(its),
            name,
            program,
            ...(bytes ? { weight: { bytes, ...(experts ? { experts } : {}) } } : {}),
            isLoaded,
            runsThem,
            canLink: kind === "lm-studio",
            its,
          };
        }),
  );
  const isThere = (file: ModelOnDisk) =>
    programs.some(({ name }) => name && isSame(name, file.program)) ||
    running.some(({ name }) => isSame(shortName(name), file.name));
  const resting = largestFirst(files)
    .filter((file) => !isThere(file))
    .map((file): AiHere => {
      const { bytes, contextTokens, experts, name, path, program } = file;
      return {
        id: path,
        name,
        program,
        weight: { bytes, ...(experts ? { experts } : {}) },
        isLoaded: false,
        runsThem: true,
        canLink: false,
        its: {
          at: path,
          bytes,
          ...(contextTokens ? { contextTokens } : {}),
          ...(isOurLarge(file) ? {} : { isSmall: true }),
        },
      };
    });
  return [...running, ...resting];
};

const onlyLetters = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");
/** Whether somebody already has the same one, such as `gemma4:26b` from Ollama for our "Gemma 4 26B". */
export const hasAlready = (all: readonly AiHere[], own: string) =>
  all.some(({ name }) => onlyLetters(name).startsWith(onlyLetters(own)));

/** The programs that somebody has to open first, because only they can run what they have. */
export const asleep = (programs: readonly Found[], { needed }: Pick<OnDisk, "needed">) =>
  needed.filter((one) => !programs.some(({ name }) => name && isSame(name, one)));

/** The reason, in the order in which it counts. */
export type Why =
  /** It has passed the small test on this computer. */
  | "passed"
  /** It's running already. */
  | "runs"
  /** It did well in our long test. */
  | "known"
  /** It's the best one that should be fast here. */
  | "fits";

/** The ones that did at least 33 of 38 things right in our long test, see "Which model" in the README. */
const known = /gemma[- ]?4\b(?!.*\be2b)|ministral[- ]?3\b.*\b(?:8|14)b/i;
/** A model with 0.8 GB did 0 of 5 in the small test, and one with 2.6 GB all of them. */
const leastBytes = 2.4e9;
/** The rest has to be enough for everything else on this computer. */
const mostOfMemory = 0.6;

/** The one that he suggests, if any of them will do. */
export const suggestOne = (
  all: readonly AiHere[],
  {
    chips,
    memoryBytes,
    tried: results = {},
  }: {
    readonly chips: readonly Chip[];
    readonly memoryBytes: number;
    /** What came out before, for each ID. */
    readonly tried?: Readonly<Record<string, Tried>>;
  },
): { readonly id: string; readonly why: Why } | undefined => {
  const rated = all.flatMap((ai) => {
    const { id, isLoaded, name, runsThem, weight } = ai;
    const tried = results[id];
    const { isSlow, right, all: wanted } = tried ?? { isSlow: false, right: 0, all: 0 };
    const hasPassed = right > 0 && right >= wanted - 1 && !isSlow;
    if (tried && !hasPassed) return [];
    const isKnown = known.test(name);
    if (!hasPassed && !isLoaded) {
      // Nobody knows how large it is, so nobody can say that it fits.
      if (!weight || weight.bytes < leastBytes) return [];
      if (weight.bytes > mostOfMemory * memoryBytes || !isQuickWith(weight, chips)) return [];
    }
    if (!hasPassed && weight && weight.bytes < leastBytes) return [];
    const why: Why = hasPassed ? "passed" : isLoaded ? "runs" : isKnown ? "known" : "fits";
    const order = [hasPassed, runsThem, isLoaded, isKnown].map(Number);
    return [{ id, why, order: [...order, weight?.bytes ?? 0] }];
  });
  const [best] = rated.toSorted((one, other) => {
    const at = one.order.findIndex((value, index) => value !== other.order[index]);
    return at === -1 ? 0 : other.order[at]! - one.order[at]!;
  });
  return best && { id: best.id, why: best.why };
};
