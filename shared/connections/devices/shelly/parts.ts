import { tidy } from "../things.ts";

// What's in a Shelly, and how it wants to hear what to do. There are two kinds of them, and both have a guide by their maker. The old ones, until
// about 2021: https://shelly-api-docs.shelly.cloud/gen1/. All others: https://shelly-api-docs.shelly.cloud/gen2/
// What real ones do differently is from the library that Home Assistant uses (Apache 2.0): https://github.com/home-assistant-libs/aioshelly

export type Values = Readonly<Record<string, unknown>>;

/** Something that one can switch or move, such as one of the two relays in it. */
export type Part = {
  // As the Shelly calls it, such as `switch:0`, or `relay/0` for an old one.
  readonly at: string;
  readonly kind: "lamp" | "plug" | "switch" | "blinds" | "opener";
  // Empty if nobody has given it one.
  readonly name: string;
  readonly dims?: true;
  readonly colors?: true;
  // From warm to cold, in kelvin.
  readonly whites?: readonly [warmest: number, coldest: number];
};
/** How a part is right now. Whatever is missing, the Shelly doesn't say. */
export type Now = {
  readonly isOn?: boolean;
  readonly brightness?: number;
  readonly watts?: number;
  // Only for blinds: how far they're open, whether they can stop at any height, and whether they move.
  readonly open?: number;
  readonly stopsAnywhere?: boolean;
  readonly isMoving?: boolean;
};
/** What a part should do. */
export type Order =
  | {
      readonly isOn: boolean;
      readonly brightness?: number;
      readonly color?: readonly [red: number, green: number, blue: number];
      readonly white?: number;
    }
  | { readonly move: "open" | "close" | "stop" }
  | { readonly open: number }
  // On if it's off, and off if it's on.
  | { readonly isPressed: true };

export const valuesOf = (value: unknown) =>
  (typeof value === "object" && value !== null ? value : {}) as Values;
const listOf = (value: unknown) => (Array.isArray(value) ? value.map(valuesOf) : []);
const textOf = (value: unknown) => (typeof value === "string" ? value : "");
/** Only what's really a number, a yes or a no. */
const given = <Name extends string, Value>(name: Name, type: string, value: unknown) =>
  (typeof value === type ? { [name]: value } : {}) as { readonly [_ in Name]?: Value };
const number = <Name extends string>(name: Name, value: unknown) =>
  given<Name, number>(name, "number", value);
const yesOrNo = <Name extends string>(name: Name, value: unknown) =>
  given<Name, boolean>(name, "boolean", value);

/** A relay that goes off by itself after so many seconds mostly opens a door or a gate. The light in a staircase stays on for longer. */
const momentS = 10;
/** What hangs on a relay. In Shelly's app, people can say that it's a light or a socket, and most leave "General". */
const relay = (type: string, model: string, offAfter: unknown): Part["kind"] => {
  if (/^light/i.test(type)) return "lamp";
  if (typeof offAfter === "number" && offAfter > 0 && offAfter <= momentS) return "opener";
  const isPlug = /^(?:SHPLG|S[A-Z\d]PL-)/.test(model) || /^(?:socket|outlet)/i.test(type);
  return isPlug ? "plug" : "switch";
};

/** The names of what one can ask a newer one to do, for each kind of part in it. */
const calls: Readonly<Record<string, string>> = {
  switch: "Switch",
  light: "Light",
  cct: "CCT",
  rgb: "RGB",
  rgbw: "RGBW",
  rgbcct: "RGBCCT",
  cover: "Cover",
};
const whatOf = (at: string) => at.split(/[:/]/)[0] ?? "";

const newParts = (model: string, config: Values, status: Values): readonly Part[] => {
  const { relay_in_thermostat: heats } = valuesOf(status.sys);
  const types = valuesOf(valuesOf(config.sys).ui_data).consumption_types;
  return Object.keys(status).flatMap((at): readonly Part[] => {
    const [what = "", place] = at.split(":");
    if (place === undefined || !(what in calls)) return [];
    const its = valuesOf(config[at]);
    const part = { at, name: tidy(its.name) };
    if (what === "cover") return [{ ...part, kind: "blinds" }];
    if (what === "switch") {
      // A thermostat uses this one itself.
      if (heats === true) return [];
      const type = textOf((Array.isArray(types) ? types : [])[Number(place)]);
      return [{ ...part, kind: relay(type, model, its.auto_off === true && its.auto_off_delay) }];
    }
    const [warmest, coldest] = Array.isArray(its.ct_range) ? its.ct_range : [];
    return [
      {
        ...part,
        kind: "lamp",
        dims: true,
        ...(what.startsWith("rgb") ? { colors: true } : {}),
        ...(what.endsWith("cct")
          ? { whites: [Number(warmest) || 2_700, Number(coldest) || 6_500] }
          : {}),
      },
    ];
  });
};

const oldParts = (model: string, settings: Values, status: Values): readonly Part[] => {
  /** An old one has a list for each kind of part. Whether it uses it right now is only in how it is. */
  const all = (list: string, path: string) =>
    listOf(status[list]).map((now, place) => ({
      its: { ...listOf(settings[list])[place], ...now },
      part: { at: `${path}/${place}`, name: tidy(listOf(settings[list])[place]?.name) },
    }));
  // A Shelly 2.5 has either two relays or blinds.
  if (settings.mode === "roller")
    return all("rollers", "roller").map(({ part }) => ({ ...part, kind: "blinds" }));
  return [
    ...all("relays", "relay").map(({ its, part }) => ({
      ...part,
      kind: relay(textOf(its.appliance_type), model, its.auto_off),
    })),
    // For a strip of light, it's either `color/0` or four times white.
    ...all("lights", model === "SHRGBW2" ? textOf(settings.mode) : "light").map(
      ({ its, part }): Part => ({
        ...part,
        kind: "lamp",
        dims: true,
        ...("red" in its ? { colors: true } : {}),
        ...("temp" in its ? { whites: ["red" in its ? 3_000 : 2_700, 6_500] } : {}),
      }),
    ),
  ];
};

/** What's in it, from its settings and from how it is right now. */
export const partsOf = (isOld: boolean, model: string, settings: Values, status: Values) =>
  (isOld ? oldParts : newParts)(model, settings, status);

const newNow = (its: Values): Now => ({
  ...yesOrNo("isOn", its.output),
  ...number("brightness", its.brightness),
  ...number("watts", its.apower),
});
const newBlinds = ({ current_pos: position, pos_control: stops, state }: Values): Now => ({
  // Before somebody has let it measure the way, it only knows both ends.
  ...number("open", stops === true ? position : { open: 100, closed: 0 }[textOf(state)]),
  stopsAnywhere: stops === true,
  isMoving: state === "opening" || state === "closing",
});
const oldNow = (its: Values, meter: Values): Now => ({
  ...yesOrNo("isOn", its.ison),
  ...number("brightness", its.mode === "color" ? its.gain : its.brightness),
  // One without a meter says 0 all the time, and has no counters.
  ...(meter.is_valid === true && meter.counters ? number("watts", meter.power) : {}),
});
const oldBlinds = ({ current_pos: position, positioning: stops, state }: Values): Now => ({
  ...(stops === true ? number("open", position) : {}),
  stopsAnywhere: stops === true,
  isMoving: state === "open" || state === "close",
});

const lists: Readonly<Record<string, string>> = { relay: "relays", roller: "rollers" };
/** How a part is, from what the whole Shelly says about itself. */
export const nowOf = (isOld: boolean, { at, kind }: Pick<Part, "at" | "kind">, status: Values) => {
  if (!isOld) return (kind === "blinds" ? newBlinds : newNow)(valuesOf(status[at]));
  const [what = "", place] = at.split("/");
  const its = listOf(status[lists[what] ?? "lights"])[Number(place)] ?? {};
  return kind === "blinds"
    ? oldBlinds(its)
    : oldNow(its, listOf(status.meters)[Number(place)] ?? {});
};

/** What a newer one gets to hear: what to do, and with which part. */
export const newRequest = (at: string, order: Order): readonly [what: string, how: Values] => {
  const [what = "", place] = at.split(":");
  const id = Number(place);
  const call = calls[what];
  if ("move" in order)
    return [`${call}.${{ open: "Open", close: "Close", stop: "Stop" }[order.move]}`, { id }];
  if ("open" in order) return [`${call}.GoToPosition`, { id, pos: order.open }];
  if ("isPressed" in order) return [`${call}.Toggle`, { id }];
  const { brightness, color, isOn: on, white } = order;
  const hasBoth = what === "rgbcct";
  return [
    `${call}.Set`,
    {
      id,
      on,
      ...(brightness === undefined ? {} : { brightness }),
      ...(color ? { rgb: color, ...(what === "rgbw" ? { white: 0 } : {}) } : {}),
      ...(white === undefined ? {} : { ct: white }),
      ...(hasBoth && (color || white !== undefined) ? { mode: color ? "rgb" : "cct" } : {}),
    },
  ];
};

/** What an old one gets to hear: where, and what. */
export const oldRequest = (
  { at, colors, whites }: Part,
  order: Order,
): readonly [path: string, what: Readonly<Record<string, string>>] => {
  if ("move" in order) return [at, { go: order.move }];
  if ("open" in order) return [at, { go: "to_pos", roller_pos: String(order.open) }];
  if ("isPressed" in order) return [at, { turn: "toggle" }];
  const { brightness, color, isOn, white } = order;
  const all = {
    turn: isOn ? "on" : "off",
    // While it shows a color, how bright it is has another name.
    ...(colors ? { gain: brightness } : {}),
    ...(whatOf(at) === "color" ? {} : { brightness }),
    ...(color ? { red: color[0], green: color[1], blue: color[2], white: 0 } : {}),
    temp: white,
    // It has to be told only if it can do both.
    ...(colors && whites && (color || white !== undefined)
      ? { mode: color ? "color" : "white" }
      : {}),
  };
  const what = Object.entries(all).flatMap(([name, value]) =>
    value === undefined ? [] : [[name, String(value)] as const],
  );
  return [at, Object.fromEntries(what)];
};

/** From the two numbers with which the standard knows colors back to red, green and blue. How bright it is comes on its own. */
export const colorAt = (x: number, y: number): readonly [number, number, number] => {
  const [wide, deep] = [x / y, (1 - x - y) / y];
  const all = [
    3.2406 * wide - 1.5372 - 0.4986 * deep,
    -0.9689 * wide + 1.8758 + 0.0415 * deep,
    0.0557 * wide - 0.204 + 1.057 * deep,
  ].map((one) => Math.max(0, one));
  const most = Math.max(...all);
  return all.map((one) => {
    const its = one / most;
    return Math.round(255 * (its > 0.0031308 ? 1.055 * its ** (1 / 2.4) - 0.055 : 12.92 * its));
  }) as [number, number, number];
};
