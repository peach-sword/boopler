import type { HomeAssistantRecipe, HomeTool } from "./home-assistant.ts";
import { answers, methods, type PassOnRecipe, type Recipe, type RequestRecipe } from "./skills.ts";

// How he reads a recipe, and where his secrets may go.
//
// Whoever has him in their hand can give him a new package, and then he still has the key and the sign-ins of the
// people at home. So a recipe can't say freely where those go:
// - There's no mark for his OpenAI key. It only goes to OpenAI, in the requests that he makes himself.
// - A recipe gets the sign-in with its own name and no other, and only in a header. For Home Assistant, it never leaves
//   him.
// - Everything goes out with `https`. Only Home Assistant may be without, because hardly anybody has a certificate for it.
//   So what he says to it is encrypted already (ask-home.ts).
// - Nothing can be filled in before the path of an address, no address goes up in its path, and `host` is his own
//   business.
// He refuses the whole package if one recipe breaks this, or if there's something in it that he doesn't know.
//
// The firmware follows the same rules. It has to read a recipe for the check with the same code as for the request.
// Otherwise the two could understand it differently, such as when a field is in there twice.
export const marks = /\{\{([^{}]+)\}\}/g;
const marksIn = (text: string) => [...text.matchAll(marks)].map(([, mark = ""]) => mark);
const hasOnly = (text: string, isAllowed: (mark: string) => boolean) =>
  marksIn(text).every(isAllowed);

export const signInMark = "sign-in";
// One line of plain letters. A line break in a header or an address could begin another one.
export const isLine = (text: string) => /^[\x20-\x7e]*$/.test(text);

// Whether an address goes up in its own path. `%2e` is a dot, too, and some read `\` as `/`.
export const climbs = (address: string) =>
  /^[^?#]*[/\\](?:\.|%2e){1,2}(?=[/\\?#]|$)/i.test(address);

const origin = /^https?:\/\/(?:[a-z0-9._-]+|\[[0-9a-f:.]+\])(?::\d{1,5})?(?=\/|$)/i;
const isEncrypted = (address: string) => /^https:/i.test(address);
const isAddress = (address: string) =>
  origin.test(address) &&
  hasOnly(address, (mark) => /^argument [A-Za-z0-9_-]{1,64}$/.test(mark)) &&
  // What gets filled in is only known later (fill.ts).
  !climbs(address.replaceAll(marks, "x")) &&
  /^[\x21-\x7e]*$/.test(address.replaceAll(marks, ""));

// He writes these himself. With another host, a server that many share could hand the request to somebody else.
const ownHeaders: readonly string[] = ["host", "content-length", "transfer-encoding", "connection"];
const isHeader = (name: string, value: string) =>
  /^[a-z0-9-]+$/i.test(name) &&
  !ownHeaders.includes(name.toLowerCase()) &&
  isLine(value) &&
  hasOnly(value, (mark) => mark === signInMark || mark === "name");

const inBody: readonly string[] = ["name", "arguments", "arguments as text"];

type Given = Readonly<Record<string, unknown>>;
const isObject = (value: unknown): value is Given =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isTexts = (value: unknown): value is Readonly<Record<string, string>> =>
  isObject(value) && Object.values(value).every((each) => typeof each === "string");
const oneOf = <T extends string>(all: readonly T[], value: unknown) =>
  all.find((each) => each === value);

const fields: Readonly<Record<Recipe["kind"], readonly string[]>> = {
  timer: [],
  note: [],
  end: [],
  request: ["method", "address", "headers", "body", "takes"],
  "pass-on": ["server", "hasSignIn", "model", "effort", "instructions"],
  "home-assistant": ["address", "tools"],
};

const readRequest = (given: Given): RequestRecipe | undefined => {
  const { address, headers, body } = given;
  const [method, takes] = [oneOf(methods, given["method"]), oneOf(answers, given["takes"])];
  if (!method || !takes || typeof address !== "string") return undefined;
  if (!isEncrypted(address) || !isAddress(address)) return undefined;
  if (!isTexts(headers) || !Object.entries(headers).every((each) => isHeader(...each)))
    return undefined;
  if (body === undefined) return { kind: "request", method, address, headers, takes };
  if (typeof body !== "string" || !hasOnly(body, (mark) => inBody.includes(mark))) return undefined;
  return { kind: "request", method, address, headers, body, takes };
};

const readPassOn = (given: Given): PassOnRecipe | undefined => {
  const { server, hasSignIn, model, effort, instructions } = given;
  return typeof server === "string" &&
    isEncrypted(server) &&
    isAddress(server) &&
    marksIn(server).length === 0 &&
    typeof hasSignIn === "boolean" &&
    typeof model === "string" &&
    typeof effort === "string" &&
    typeof instructions === "string"
    ? { kind: "pass-on", server, hasSignIn, model, effort, instructions }
    : undefined;
};

// Only his own script. People may have others at home, such as one that opens the door.
const isHisScript = (script: unknown) =>
  typeof script === "string" && /^boopler_[a-z0-9_]{1,56}$/.test(script);
const isHomeTool = (value: unknown): value is HomeTool => {
  if (!isObject(value)) return false;
  const { script, number, asks, ...others } = value;
  const onlyAsks = script === undefined && number === undefined;
  return (
    typeof asks === "string" &&
    (onlyAsks || (isHisScript(script) && typeof number === "string")) &&
    Object.keys(others).length === 0
  );
};

const readHomeAssistant = ({ address, tools }: Given): HomeAssistantRecipe | undefined =>
  typeof address === "string" &&
  isAddress(address) &&
  marksIn(address).length === 0 &&
  isObject(tools) &&
  Object.values(tools).every(isHomeTool)
    ? { kind: "home-assistant", address, tools: tools as HomeAssistantRecipe["tools"] }
    : undefined;

export const readRecipe = (text: string): Recipe | undefined => {
  let given: unknown;
  try {
    given = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isObject(given)) return undefined;
  const kind = oneOf(Object.keys(fields) as Recipe["kind"][], given["kind"]);
  if (!kind || !Object.keys(given).every((field) => ["kind", ...fields[kind]].includes(field)))
    return undefined;
  switch (kind) {
    case "request":
      return readRequest(given);
    case "pass-on":
      return readPassOn(given);
    case "home-assistant":
      return readHomeAssistant(given);
    default:
      return { kind };
  }
};

// Only for something at home that proves who it is with a certificate of its own. For OpenAI, he only trusts his own.
export const mayHaveCertificate = (recipe: Recipe | undefined) =>
  (recipe?.kind === "request" || recipe?.kind === "home-assistant") &&
  isEncrypted(recipe.address) &&
  !/^https:\/\/(?:[^/:]+\.)?openai\.com(?=[/:]|$)/i.test(recipe.address);

// Where the sign-in of a recipe goes. If a new package changes that, the sign-in doesn't count any more (take.ts).
// Undefined for a recipe without one.
export const placeOf = (recipe: Recipe, certificate = "") => {
  // Nowhere, it stays with him. So it still counts if only the address is new.
  if (recipe.kind === "home-assistant") return recipe.kind;
  if (recipe.kind === "pass-on" && recipe.hasSignIn) return `pass-on ${recipe.server}`;
  const isUsed =
    recipe.kind === "request" &&
    Object.values(recipe.headers).some((value) => marksIn(value).includes(signInMark));
  return isUsed ? `request ${recipe.address}\n${certificate}` : undefined;
};
