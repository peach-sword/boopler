import { services } from "../../shared/connections/types.ts";
import { ais, presses, type Action } from "../app/state.ts";

/*
 * What comes in at `/act`. The page only sends what fits, but an older page or another program on this computer can send anything. So nothing behind
 * this has to doubt what kind of a value it gets. Whether it makes sense there, such as the ID of a Boopler, is still up to whoever uses it.
 */

type Reads = (value: unknown) => boolean;
const text: Reads = (value) => typeof value === "string";
const flag: Reads = (value) => typeof value === "boolean";
const record: Reads = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const oneOf =
  (all: readonly unknown[]): Reads =>
  (value) =>
    all.includes(value);
const orNull =
  (reads: Reads): Reads =>
  (value) =>
    value === null || reads(value);
const maybe =
  (reads: Reads): Reads =>
  (value) =>
    value === undefined || reads(value);
const texts: Reads = (value) => Array.isArray(value) && value.every(text);

/** Every action with its fields. TypeScript says so if one is missing. */
const actions: Readonly<Record<Action["do"], Readonly<Record<string, Reads>>>> = {
  add: {},
  "stop-adding": {},
  look: {},
  "looks-like": { quarters: oneOf([0, 1, 2, 3, 4]) },
  change: {
    id: text,
    name: maybe(text),
    room: maybe(text),
    color: maybe(text),
    thinkingColor: maybe(text),
  },
  place: { id: text, spot: record },
  remove: { id: text },
  "find-choices": { id: text },
  "look-into": { id: text, choice: text },
  "set-shortcut": { id: text, press: oneOf(presses), shortcut: orNull(record) },
  "try-shortcut": { id: text, press: oneOf(presses) },
  "close-farewell": { id: text },
  "forget-said": { id: maybe(text) },
  connect: { service: maybe(oneOf(services)), address: maybe(text) },
  "stop-connecting": {},
  "show-code": { picture: text },
  "change-connection": {
    id: text,
    name: maybe(text),
    isOn: maybe(flag),
    mayOnlyRead: maybe(flag),
    mayOpenDoors: maybe(flag),
    allowed: maybe(orNull(texts)),
  },
  "change-item": { id: text, item: text, name: maybe(text), isUsed: maybe(flag) },
  "look-at-items": { id: text },
  disconnect: { id: text },
  "run-on": { ai: oneOf(ais) },
  "say-untrained": { account: text },
  "save-key": { ai: oneOf(ais), key: text },
  "remove-key": { ai: oneOf(ais) },
  "sign-in": { ai: oneOf(ais), isOther: maybe(flag) },
  "stop-signing-in": {},
  "find-local": {},
  "use-local": { id: text },
  "stop-getting-local": {},
  "find-models": { address: text, key: text },
  "use-other": { address: text, model: text },
  "know-network": {},
  "get-hearing": {},
  "get-better-ears": {},
  "leave-better-ears": {},
  "stop-getting-hearing": {},
  "remove-hearing": {},
  "choose-voice": { of: text, voice: text },
  set: { settings: record },
};
const isAction = (name: unknown): name is Action["do"] =>
  typeof name === "string" && Object.hasOwn(actions, name);

/** The action with the fields that it has, or nothing if one of them can't be right. */
export function readAction(value: unknown): Action | undefined {
  if (!record(value)) return undefined;
  let given = value as Record<string, unknown>;
  if (!isAction(given.do)) return undefined;
  let fields = Object.entries(actions[given.do]);
  if (!fields.every(([name, reads]) => reads(given[name]))) return undefined;
  // Without a service, somebody has typed in an address.
  if (given.do === "connect" && given.service === undefined && given.address === undefined)
    return undefined;
  let its = fields.flatMap(([name]) => (given[name] === undefined ? [] : [[name, given[name]]]));
  return { do: given.do, ...Object.fromEntries(its) } as Action;
}
