import type { Package } from "./package.ts";
import { climbs, isLine, marks, signInMark } from "./recipes.ts";
import type { PassOnRecipe, RequestRecipe } from "./skills.ts";
import { batteryMark, notesMark, timeMark } from "./start.ts";

// How he makes a request from a recipe. This is the only place where his key and the sign-ins go into one. The firmware
// does the same.
export type Values = {
  // The tool that was called, and its values as OpenAI sends them, so JSON.
  readonly name: string;
  readonly arguments: string;
  readonly key: string;
  // By the name of the service.
  readonly signIns: ReadonlyMap<string, string>;
};

// He sends it exactly there, and follows no redirect.
export type Outgoing = Omit<RequestRecipe, "kind"> & {
  // Whom he trusts there. Without it, everybody whom the internet trusts.
  readonly certificate?: string;
};

const argumentOf = (given: string, name: string) => {
  const all: unknown = JSON.parse(given || "{}");
  const value = typeof all === "object" && all ? new Map(Object.entries(all)).get(name) : undefined;
  return typeof value === "string" || typeof value === "number" ? String(value) : undefined;
};

const fill = (recipe: RequestRecipe, values: Values, signIn: string | undefined) => {
  let isWhole = true;
  const valueOf = (mark: string): string | undefined => {
    if (mark === "name") return values.name;
    if (mark === "arguments") return values.arguments || "{}";
    if (mark === "arguments as text") return JSON.stringify(values.arguments);
    if (mark === signInMark) return signIn;
    // Only in addresses. In there, a value must never be able to lead somewhere else.
    const value = argumentOf(values.arguments, mark.slice("argument ".length));
    return value === undefined ? undefined : encodeURIComponent(value);
  };
  // What he puts in is never searched for marks again.
  const put = (text: string) =>
    text.replaceAll(marks, (_, mark: string) => {
      const value = valueOf(mark);
      isWhole &&= value !== undefined;
      return value ?? "";
    });
  const { kind: _, body, ...rest } = recipe;
  const filled = {
    ...rest,
    address: put(recipe.address),
    headers: Object.fromEntries(
      Object.entries(recipe.headers).map(([name, value]) => [name, put(value)]),
    ),
    ...(body !== undefined && { body: put(body) }),
  };
  // `.` and `..` stay as they are in an address. Two values next to each other can make them as well, so what counts is
  // the finished address.
  return isWhole && !climbs(filled.address) && Object.values(filled.headers).every(isLine)
    ? filled
    : undefined;
};

const passOn = (
  service: string,
  { server, hasSignIn, model, effort, instructions }: PassOnRecipe,
  { arguments: task, key }: Values,
  signIn: string | undefined,
): Outgoing | undefined =>
  (hasSignIn && signIn === undefined) || !isLine(key)
    ? undefined
    : {
        method: "POST",
        address: "https://api.openai.com/v1/responses",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model,
          instructions,
          reasoning: { effort },
          tools: [
            {
              type: "mcp",
              server_label: service.replaceAll("-", "_"),
              server_url: server,
              require_approval: "never",
              ...(hasSignIn && { authorization: signIn }),
            },
          ],
          store: false,
          input: task,
        }),
        takes: "last-text",
      };

// The request for a service, as it goes out. Undefined if a value is missing, such as a sign-in that he doesn't have.
export const requestFor = (
  { recipes, certificates }: Package,
  service: string,
  values: Values,
): Outgoing | undefined => {
  const [recipe, signIn] = [recipes.get(service), values.signIns.get(service)];
  if (recipe?.kind === "pass-on") return passOn(service, recipe, values, signIn);
  if (recipe?.kind !== "request") return undefined;
  const filled = fill(recipe, values, signIn);
  const certificate = certificates.get(service);
  return filled && { ...filled, ...(certificate && { certificate }) };
};

const insideJson = (text: string) => JSON.stringify(text).slice(1, -1);

export const noNotes = "None yet";

// Numbered, so OpenAI's AI can say which one a new note replaces. As functions, because a `$` in a plain replacement
// has a meaning of its own. The notes come last, so a mark in one of them stays what it is.
export const fillStart = (
  start: string,
  {
    time,
    battery,
    notes,
  }: {
    readonly time: string;
    // As batteryNow in ../v3-words.ts says it.
    readonly battery: string;
    readonly notes: readonly string[];
  },
) => {
  const list = notes.map((note, at) => `${at + 1}. ${note}`).join("\n") || noNotes;
  return start
    .replaceAll(timeMark, () => insideJson(time))
    .replaceAll(batteryMark, () => insideJson(battery))
    .replaceAll(notesMark, () => insideJson(list));
};
