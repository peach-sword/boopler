import { clockChanges, type ClockChange } from "./clock.ts";
import { readParts, writeParts } from "./parts.ts";
import { mayHaveCertificate, placeOf, readRecipe } from "./recipes.ts";
import { ownSkills, type Recipe } from "./skills.ts";
import { hasOnly, startMarks, startOf, type Home } from "./start.ts";

// Everything a Boopler needs to hold conversations without a computer, except for his OpenAI key and the sign-ins,
// which he gets by themselves. The phone app or our software makes it, and he keeps it in his flash.
export type Package = {
  readonly clock: readonly ClockChange[];
  // The first message of every conversation, with the places for the time and his notes.
  readonly start: string;
  // By the name of the recipe that needs it.
  readonly certificates: ReadonlyMap<string, string>;
  readonly recipes: ReadonlyMap<string, Recipe>;
  // Which recipe a tool belongs to.
  readonly tools: ReadonlyMap<string, string>;
};

const only = "-";
const kinds: readonly string[] = ["clock", "start", "certificate", "recipe", "tool"];

// `known` are the marks that his program knows for the start. An app can't ask him, so see `older` in give.ts.
export const makePackage = (home: Home, now: Date, known = startMarks) => {
  const skills = [...ownSkills, ...(home.skills ?? [])];
  const tools = skills.flatMap(({ id, tools: its }) =>
    its.map(({ name }) => ({ kind: "tool", name, text: id })),
  );
  // OpenAI calls a tool by its name alone.
  const names = [...tools.map(({ name }) => name), ...skills.map(({ id }) => `recipe ${id}`)];
  const twice = names.find((name, at) => names.indexOf(name) !== at);
  if (twice) throw new Error(`there are two of ${twice}`);
  // The app can't make one that he refuses.
  const refused = skills.find(
    ({ recipe, certificate }) =>
      !readRecipe(JSON.stringify(recipe)) || (certificate && !mayHaveCertificate(recipe)),
  );
  if (refused) throw new Error(`he wouldn't take the recipe for ${refused.id}`);
  return writeParts([
    { kind: "clock", name: only, text: JSON.stringify(clockChanges(home.timeZone, now)) },
    { kind: "start", name: only, text: JSON.stringify(startOf(home, skills, known)) },
    ...skills.flatMap(({ id, certificate }) =>
      certificate ? [{ kind: "certificate", name: id, text: certificate }] : [],
    ),
    ...skills.map(({ id, recipe }) => ({
      kind: "recipe",
      name: id,
      text: JSON.stringify(recipe),
    })),
    ...tools,
  ]);
};

// What he does with it once it's complete. Undefined if a part is missing or in there twice, if a recipe isn't as it should
// be, or if the start has a mark that he doesn't know. Then he keeps the old one.
export const readPackage = (bytes: Uint8Array, known = startMarks): Package | undefined => {
  const parts = readParts(bytes);
  if (!parts?.every(({ kind }) => kinds.includes(kind))) return undefined;
  if (new Set(parts.map(({ kind, name }) => `${kind} ${name}`)).size < parts.length)
    return undefined;
  const all = (wanted: string) =>
    new Map(parts.filter(({ kind }) => kind === wanted).map(({ name, text }) => [name, text]));
  const [clock, start] = [all("clock").get(only), all("start").get(only)];
  const [tools, certificates] = [all("tool"), all("certificate")];
  const recipes = new Map<string, Recipe>();
  for (const [name, text] of all("recipe")) {
    const recipe = readRecipe(text);
    if (!recipe) return undefined;
    recipes.set(name, recipe);
  }
  const isWhole =
    [...tools.values()].every((recipe) => recipes.has(recipe)) &&
    [...certificates.keys()].every((name) => mayHaveCertificate(recipes.get(name)));
  if (!clock || !start || !isWhole || !hasOnly(start, known)) return undefined;
  try {
    return {
      clock: JSON.parse(clock) as readonly ClockChange[],
      start,
      certificates,
      recipes,
      tools,
    };
  } catch {
    return undefined;
  }
};

// The sign-ins that he needs for a package, and where each one goes. By the name of the service.
export const placesIn = (
  bytes: Uint8Array,
  known = startMarks,
): ReadonlyMap<string, string> | undefined => {
  const his = readPackage(bytes, known);
  return (
    his &&
    new Map(
      [...his.recipes].flatMap(([name, recipe]) => {
        const place = placeOf(recipe, his.certificates.get(name));
        return place === undefined ? [] : [[name, place] as const];
      }),
    )
  );
};
