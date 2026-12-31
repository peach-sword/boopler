/*
 * What a script in Home Assistant moves. An AI only hears its name and what somebody has written about it, and "Coming home" can open the
 * garage, too. Home Assistant tells the rest over a WebSocket, and nowhere else.
 */

type Fields = Readonly<Record<string, unknown>>;
export const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Asks Home Assistant for one thing. There's nothing if it doesn't want to tell that, for example to somebody who isn't an administrator. */
export type AskHome = (command: Fields) => Promise<unknown>;

/** Opens the connection, asks whatever has to be asked, and closes it again. */
export const inHome = async <Its>(
  {
    headers,
    key,
    signal,
    url,
  }: {
    readonly url: URL;
    readonly headers: Readonly<Record<string, string>>;
    readonly key: string;
    readonly signal: AbortSignal;
  },
  work: (ask: AskHome) => Promise<Its>,
): Promise<Its> => {
  signal.throwIfAborted();
  const to = new URL(url);
  to.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(to, { headers } as never);
  const isIn = Promise.withResolvers<void>();
  const answers = new Map<unknown, (result: unknown) => void>();
  // Whoever still waits hears of the end from this one.
  const over = Promise.withResolvers<never>();
  over.promise.catch(() => undefined);
  const end = (why: string) => over.reject(new Error(why));
  socket.addEventListener("message", ({ data }) => {
    const said = JSON.parse(String(data)) as Fields;
    if (said.type === "auth_required")
      socket.send(JSON.stringify({ type: "auth", access_token: key }));
    else if (said.type === "auth_ok") isIn.resolve();
    else if (said.type === "auth_invalid") end("Home Assistant doesn't let him in");
    else answers.get(said.id)?.(said.success === true ? said.result : undefined);
  });
  socket.addEventListener("close", () => end("Home Assistant has hung up"));
  socket.addEventListener("error", () => end("Home Assistant doesn't answer"));
  const stop = () => end("it took too long");
  signal.addEventListener("abort", stop, { once: true });
  const ask: AskHome = (command) => {
    const id = answers.size + 1;
    const answer = Promise.withResolvers<unknown>();
    answers.set(id, answer.resolve);
    socket.send(JSON.stringify({ id, ...command }));
    return Promise.race([answer.promise, over.promise]);
  };
  try {
    await Promise.race([isIn.promise, over.promise]);
    return await work(ask);
  } finally {
    signal.removeEventListener("abort", stop);
    socket.close();
  }
};

/** What a script only checks, or what it waits for. That moves nothing. */
const onlyLooks: ReadonlySet<string> = new Set([
  "and",
  "conditions",
  "if",
  "not",
  "or",
  "until",
  "wait_for_trigger",
  "wait_template",
  "while",
]);
/** The same script without that, and without what somebody has switched off in it. */
const deedsIn = (value: unknown): unknown => {
  if (Array.isArray(value))
    return value
      .filter((one) => !isFields(one) || (!("condition" in one) && one.enabled !== false))
      .map(deedsIn);
  if (!isFields(value)) return value;
  const inside = Object.entries(value).filter(([key]) => !onlyLooks.has(key));
  return Object.fromEntries(inside.map(([key, one]) => [key, deedsIn(one)]));
};
/** What a step hands over isn't a step itself, such as the buttons in a message, which have an "action", too. */
const handedOver: ReadonlySet<string> = new Set(["data", "data_template", "target", "variables"]);
/** Each step in it, however deep that is. */
const stepsIn = (value: unknown): readonly Fields[] => {
  if (Array.isArray(value)) return value.flatMap(stepsIn);
  if (!isFields(value)) return [];
  const inside = Object.entries(value).filter(([key]) => !handedOver.has(key));
  return [value, ...inside.flatMap(([, one]) => stepsIn(one))];
};

/** In small letters, because Home Assistant doesn't mind capitals. */
const plain = (value: unknown = "") =>
  (typeof value === "string" ? value : JSON.stringify(value)).toLowerCase();
const isFormula = (value: unknown) => /\{[{%]/.test(plain(value));
const namesIn = (text: string): readonly string[] => text.match(/\b[a-z_]+\.[a-z0-9_]+\b/g) ?? [];
/** A message such as "The garage is {{ states('cover.garage_door') }}" only looks at it. */
const withoutLooks = (text: string) =>
  text.replace(/\b(?:states|is_state|state_attr|is_state_attr)\(\s*\\?["'][^"'\\]*/g, " ");

/** Where a step names what it moves. A room, a floor, a label or a device stands for everything in it. */
const targets = ["entity_id", "entities", "area_id", "device_id", "floor_id", "label_id"];

/** What one of these stands for, by its names inside of Home Assistant. "anything" if it doesn't say that. */
const thingsIn = async ([key, its]: readonly [key: string, its: unknown], ask: AskHome) => {
  if (key === "entities") return [];
  if (key !== "entity_id") {
    const answer = await ask({ type: "extract_from_target", target: { [key]: its } });
    const all = isFields(answer) ? answer.referenced_entities : undefined;
    return Array.isArray(all) ? all.map(String) : ["anything"];
  }
  // Home Assistant also takes the number of a thing there. The page for scripts writes that for a device. And it takes "all", which has no number.
  const numbers = [its].flat().filter((one) => !String(one).includes("."));
  if (!numbers.length) return [];
  const list = await ask({ type: "config/entity_registry/list" });
  const all: readonly unknown[] = Array.isArray(list) ? list : [];
  return numbers.map((number) => {
    const found = all.find((one) => isFields(one) && one.id === number);
    return isFields(found) ? String(found.entity_id) : "anything";
  });
};

/** All kinds of things in this home, and those of them that can be a door or hold one. */
export type Kinds = { readonly all: ReadonlySet<string>; readonly doors: readonly string[] };

/** What one step moves in the rooms and devices that it names. "anything" if nobody can know that beforehand. */
const reachOf = async (step: Fields, ask: AskHome, kinds: Kinds): Promise<readonly string[]> => {
  const { action, data, data_template: older, device_id: device, domain, service, target } = step;
  // The last one is a step for a device. It says its kind somewhere else.
  const what = plain(action ?? service ?? step.service_template ?? (device && `${domain}.`));
  // `light.turn_on` only reaches lamps, whatever it names, and so does `light.turn_{{ … }}`. `homeassistant.turn_on` reaches everything.
  const word = /^\s*([a-z_]+)\./.exec(what)?.[1];
  const kind = word && kinds.all.has(word) ? word : undefined;
  if (kind && !kinds.doors.includes(kind)) return [];
  // If a formula says what happens, that can be any script.
  if (!word || word === "script") {
    if (isFormula(what)) return ["anything"];
    // It starts another script by its name, and he looks into that one, too.
    if (!/\.(?:turn_on|toggle)$/.test(what)) return [];
  }
  const parts = [step, data, older, target];
  const named = parts.flatMap((part) =>
    isFields(part) ? Object.entries(part).filter(([key]) => targets.includes(key)) : [],
  );
  // Home Assistant also takes a whole part as one formula.
  if (parts.some((part) => typeof part === "string") || isFormula(named)) return ["anything"];
  const things = await Promise.all(named.map((one) => thingsIn(one, ask)));
  return things.flat().filter((one) => !kind || one === "anything" || one.startsWith(`${kind}.`));
};

/**
 * Everything that this script moves, by its names inside of Home Assistant, also through other scripts. "anything" is in there if it can be
 * everything at home.
 *
 * Home Assistant only tells that to an administrator, and for everybody else, it's undefined. They can ask what a script has to do with
 * (`search/related`), but that never says if there's more in it: with a lamp and a room, it names only the lamp.
 */
export const movedBy = async (
  script: string,
  ask: AskHome,
  kinds: Kinds,
  seen = new Set<string>(),
): Promise<readonly string[] | undefined> => {
  if (seen.has(script)) return [];
  seen.add(script);
  const whole = await ask({ type: "script/config", entity_id: script });
  if (!isFields(whole)) return undefined;
  const deeds = deedsIn(whole.config);
  const reached = await Promise.all(stepsIn(deeds).map((step) => reachOf(step, ask, kinds)));
  const moved = [...new Set([...namesIn(withoutLooks(plain(deeds))), ...reached.flat()])];
  const others = moved.filter((one) => one.startsWith("script."));
  const next = await Promise.all(others.map((one) => movedBy(one, ask, kinds, seen)));
  return [...moved, ...next.flatMap((all) => all ?? [])];
};
