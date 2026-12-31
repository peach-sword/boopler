import { hasToRun, saysNothing } from "../connections/devices/plugs.ts";
import {
  actionsOf,
  chosen,
  forAllKinds,
  homeAssistant,
  isUnclear,
  its,
  itStaysOn,
  kindOf,
  kinds,
  nameOf,
  picked,
  type Device,
} from "./home-assistant.ts";
import type { Skill } from "./skills.ts";

// The app's half of the encrypted way: what it does in Home Assistant while people connect him, and later when they
// disconnect him. It works with their own sign-in, and gives that back afterwards. Then he has something of his own.
//
// It puts four things into Home Assistant, and people have to read that before they say yes (README.md):
// - his registration, as a phone app has one. That's his address and his secret,
// - a list of what people have picked. He can't change anything else, and he can't ask about it either,
// - a script that everything goes through that he changes. It takes each message once, only for ten seconds, and only
//   for something in the list. Without it, somebody could send an old command again,
// - a counter, where the script remembers what it has taken.
export type HomeLink = {
  // Over its websocket. Fails if Home Assistant says no.
  readonly command: (type: string, fields?: object) => Promise<unknown>;
  // With the sign-in. A web page of another address can't do that, so in the app it's up to the phone.
  readonly request: (
    method: "POST" | "DELETE",
    path: string,
    body?: object,
  ) => Promise<{ readonly status: number; readonly body: unknown }>;
};

export const homeProblems = [
  // Older than 2024.8, so it doesn't know `action` in a script yet.
  "too-old",
  // Only an administrator may add a script.
  "not-admin",
  // Somebody has taken these out of the settings that every Home Assistant begins with.
  "no-phone-apps",
  "no-scripts",
  "failed",
] as const;
export type HomeProblem = (typeof homeProblems)[number];
export class HomeError extends Error {
  constructor(readonly why: HomeProblem) {
    super(why);
  }
}

// One that people can pick. `isUsual` is what the app has picked before they look, and with `couldRun` it could be the freezer.
export type Choice = Device & { readonly isUsual: boolean; readonly couldRun: boolean };

type Row = Readonly<Record<string, unknown>>;
const rows = (value: unknown) => (Array.isArray(value) ? value : []) as readonly Row[];
const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined);
const inside = (value: unknown, key: string) => (value as Row | null | undefined)?.[key];

// The same as Home Assistant shows to its own assistant. Of the many sensors, most only say something about a device.
const sensors: Readonly<Record<string, readonly string[]>> = {
  sensor: [
    "aqi",
    "carbon_dioxide",
    "carbon_monoxide",
    "humidity",
    "pm10",
    "pm25",
    "temperature",
    "volatile_organic_compounds",
  ],
  binary_sensor: ["door", "garage_door", "lock", "motion", "opening", "presence", "window"],
};
// Home Assistant doesn't show these to its assistant by itself.
const notUsual = ["lock", "input_boolean"];
// These show a door or a lock as a plain switch, such as "Evacuation", which opens all doors. No others do, of the 1,097
// switches that Home Assistant 2026.12.4 names itself.
const withDoors = ["unifi_access", "bosch_alarm", "yale_smart_alarm"];

const reach = {
  mayBeIn: Object.keys(kinds).filter((kind) => kinds[kind]!.actions),
  // Whoever talks near him could let somebody in with these.
  waysIn: ["door", "garage", "gate", "window"],
  // Where Home Assistant says what's in a scene or a group. The second one is there since 2026.4, also for groups that
  // another program has made, such as Zigbee2MQTT.
  partsAre: ["entity_id", "group_entities"],
} as const;
// Whether he may change something, in Home Assistant's language for templates. A scene or a group reaches everything
// that's in it, so all of that has to be allowed as well, on every level and at the moment when he uses it:
// - it's of a kind that he may change, and no way in,
// - people have picked it, or it's one of the hidden parts that they have seen in here (`parts`). In the list, those stand
//   as "light.bulb in light.lamp", so the yes doesn't count anywhere else.
// Something in there that's gone doesn't count, because nothing can happen to it. But the thing itself has to be there, or
// Home Assistant says that it has worked.
// Nobody can see what's in a scene from somewhere else, such as another maker's app, so he doesn't get those. And nobody
// has more than nine groups in each other.
const mayChange = [
  "{% macro may_change(e, picked) %}",
  "{% set seen = namespace(ids=[e], last=[e], fine=true) %}",
  "{% for _ in range(9) %}{% set inside = namespace(ids=[]) %}",
  "{% for x in seen.last %}{% for fact in partsAre %}{% set parts = state_attr(x, fact) or [] %}",
  "{% set inside.ids = inside.ids + ([parts] if parts is string else parts | list) %}",
  "{% endfor %}{% endfor %}",
  "{% set seen.last = inside.ids | unique | reject('in', seen.ids) | list %}",
  "{% set seen.ids = seen.ids + seen.last %}{% endfor %}",
  "{% for x in seen.ids if states[x] %}{% if x.split('.')[0] not in mayBeIn",
  " or state_attr(x, 'device_class') in waysIn",
  " or x.startswith('scene.') and not state_attr(x, 'entity_id')",
  " or x not in picked and x ~ ' in ' ~ e not in picked",
  " %}{% set seen.fine = false %}{% endif %}{% endfor %}",
  "{{ 'yes' if states[e] and seen.fine and not seen.last }}{% endmacro %}",
].join("");

// What stands in the list in Home Assistant.
const listOf = (devices: readonly Device[]) =>
  devices.flatMap(({ id, staysOn, parts = [] }) => [
    id,
    ...(staysOn ? [id + itStaysOn] : []),
    ...(staysOn === "unclear" ? [id + isUnclear] : []),
    ...parts.map((part) => `${part.id} in ${id}`),
  ]);

// Those that he may change if people pick all of these. The script asks the same again each time.
const changeableOf = async ({ request }: HomeLink, devices: readonly Device[]) => {
  const ids = devices.map(({ id }) => id);
  const { status, body } = await request("POST", "/api/template", {
    template: `${mayChange}{% for e in ids if may_change(e, picked) == 'yes' %}{{ e }}\n{% endfor %}`,
    variables: { ids, picked: listOf(devices), ...reach },
  });
  if (status !== 200) throw new HomeError(status === 401 ? "not-admin" : "failed");
  return new Set(String(body).split("\n"));
};

// A scene that he can't use isn't there at all, because there's nothing to see about it.
const whatHeMay = async (link: HomeLink, devices: readonly Device[]) => {
  const changeable = await changeableOf(link, devices);
  return devices
    .map((device): Device => ({ ...device, isOnlyToLookAt: !changeable.has(device.id) }))
    .filter(({ id, isOnlyToLookAt }) => !isOnlyToLookAt || kindOf(id) !== "scene");
};

// Everything at home that he could do something with.
export const devicesAt = async (link: HomeLink): Promise<readonly Choice[]> => {
  const { command } = link;
  const [states, entities, machines, areas, shown, unknown] = await Promise.all([
    command("get_states"),
    command("config/entity_registry/list"),
    command("config/device_registry/list"),
    command("config/area_registry/list"),
    command("homeassistant/expose_entity/list"),
    command("homeassistant/expose_new_entities/get", { assistant: "conversation" }),
  ]);
  const byId = (all: unknown, key: string) => new Map(rows(all).map((row) => [row[key], row]));
  const [entries, byState] = [byId(entities, "entity_id"), byId(states, "entity_id")];
  const [machineOf, rooms] = [byId(machines, "id"), byId(areas, "area_id")];
  const factOf = (id: string, fact: string) => inside(byState.get(id)?.["attributes"], fact);
  // People can show a switch as something else. If that's a lock, the switch still opens it.
  const shownElsewhere = rows(entities).map(({ options }) =>
    inside(inside(options, "switch_as_x"), "entity_id"),
  );
  const isFit = (id: string) => {
    const entry = entries.get(id);
    const isAside = [
      entry?.["disabled_by"],
      // Only there to set a device up, such as the privacy mode of a camera.
      entry?.["entity_category"],
      shownElsewhere.includes(id),
      kindOf(id) === "switch" && withDoors.includes(String(entry?.["platform"])),
    ];
    const isWanted = sensors[kindOf(id)]?.includes(text(factOf(id, "device_class")) ?? "") ?? true;
    return kinds[kindOf(id)] !== undefined && isWanted && !isAside.some(Boolean);
  };
  const isHidden = (id: string) => Boolean(entries.get(id)?.["hidden_by"]);
  const fit = [...byState.keys()].map(String).filter(isFit);
  // Everything that's in it on every level, and itself.
  const allIn = (id: string) => {
    const all = new Set([id]);
    // This also goes through what comes in on the way.
    for (const each of all)
      for (const part of reach.partsAre.map((fact) => factOf(each, fact) ?? []).flat())
        if (byState.has(part)) all.add(String(part));
    return all;
  };
  const nameOfOne = (id: string) => text(factOf(id, "friendly_name")) ?? id;
  const makersOf = (id: string) => {
    const machine = machineOf.get(entries.get(id)?.["device_id"]);
    return ["manufacturer", "model", "model_id"].flatMap((fact) => text(machine?.[fact]) ?? []);
  };
  // Whether the freezer or the router could hang on it, or on something in it, and why.
  const whyItStays = (id: string): Device["staysOn"] => {
    const plugs = [...allIn(id)].filter((each) =>
      ["switch", "input_boolean"].includes(kindOf(each)),
    );
    if (plugs.some((each) => hasToRun(nameOfOne(each)))) return "runs";
    return plugs.some((each) => saysNothing(nameOfOne(each), makersOf(each)))
      ? "unclear"
      : undefined;
  };
  const devices = fit
    .filter((id) => !isHidden(id))
    .map((id): Device => {
      const entry = entries.get(id);
      const area = entry?.["area_id"] ?? machineOf.get(entry?.["device_id"])?.["area_id"];
      const room = text(rooms.get(area)?.["name"]);
      const staysOn = whyItStays(id);
      const all = allIn(id);
      // What Home Assistant hides, but what people could pick otherwise. Nobody says yes to anything else in there, so then
      // he can't use the whole scene or group.
      const parts = fit
        .filter((each) => each !== id && all.has(each) && isHidden(each))
        .map((part) => ({ id: part, name: nameOfOne(part) }));
      return {
        id,
        name: nameOfOne(id),
        ...(room && { room }),
        // A scene only does what people have put into it.
        ...(staysOn && kinds[kindOf(id)]?.actions?.includes("turn_off") && { staysOn }),
        ...(parts.length > 0 && { parts }),
      };
    });
  // The same as Home Assistant shows to its own assistant. What people have taken away from that isn't in its answer, so
  // that has to come from the entry of the device.
  const isUsual = (id: string) => {
    const entry = entries.get(id);
    if (!entry)
      return inside(inside(inside(shown, "exposed_entities"), id), "conversation") === true;
    const decided = inside(inside(entry["options"], "conversation"), "should_expose");
    const isNew = inside(unknown, "expose_new") === true && !notUsual.includes(kindOf(id));
    return typeof decided === "boolean" ? decided : isNew;
  };
  return (await whatHeMay(link, devices)).map((device) => ({
    ...device,
    couldRun: whyItStays(device.id) !== undefined,
    // Nobody has said yes to the freezer just because Home Assistant shows every plug to its assistant.
    isUsual: isUsual(device.id) && !whyItStays(device.id),
  }));
};

const texts = {
  en: {
    script:
      "Everything goes through here that your Boopler switches. It takes each of his messages only once, so nobody can send an old one again. Please leave it as it is. The Boopler app takes it away when you disconnect him.",
  },
  de: {
    script:
      "Hier geht alles durch, was dein Boopler schaltet. Jede seiner Nachrichten zählt nur einmal, damit niemand eine alte noch einmal schicken kann. Bitte lass es so, wie es ist. Die Boopler-App entfernt es wieder, wenn du ihn trennst.",
  },
} as const;

// In microseconds, as everything here.
const fresh = 10 * 1_000_000;
// These would reach further than what's in the list.
const further = ["area_id", "device_id", "floor_id", "label_id"];

export const scriptFor = (mark: string, title: string, language: keyof typeof texts) => {
  const counter = `counter.${nameOf(mark)}`;
  return {
    alias: title,
    description: texts[language].script,
    mode: "queued",
    max: 10,
    variables: { ...reach, actions: actionsOf(Object.keys(kinds)), forAllKinds, further },
    sequence: [
      {
        condition: "template",
        value_template: [
          mayChange,
          its,
          picked(mark),
          chosen,
          "{% set ok = namespace(all=chosen | length > 0) %}",
          "{% for e in chosen if may_change(e, picked) != 'yes' %}{% set ok.all = false %}{% endfor %}",
          "{% set time = as_timestamp(now()) * 1000000 %}",
          `{% set last = states('${counter}') | int %}`,
          // If the last one is from the future, the clock was wrong. Then he gets the next number after that one.
          `{{ m | int > last and ((time - m | int) | abs < ${fresh} or m | int == last + 1)`,
          "and ok.all and call.keys() | select('in', further) | list | length == 0",
          "and (call.action in forAllKinds or call.action in actions",
          "and its | map('regex_replace', '[.].*', '') | unique | list == [call.action.split('.')[0]]) }}",
        ].join("\n"),
      },
      {
        action: "counter.set_value",
        target: { entity_id: counter },
        data: { value: "{{ m | int }}" },
      },
      {
        action: "{{ call.action }}",
        data: [
          its,
          picked(mark),
          chosen,
          "{{ dict(call.items() | rejectattr(0, 'in', ['action', 'named', 'asked_for', 'entity_id']), entity_id=chosen) }}",
        ].join("\n"),
      },
      // Only after everything has worked, so he hears whether it did.
      { action: "counter.increment", target: { entity_id: counter } },
    ],
  };
};

const scriptAt = (mark: string) => `/api/config/script/config/${nameOf(mark)}`;
const [triesForScript, waitMs] = [50, 100];

export type Connecting = {
  // Where he reaches Home Assistant at home, such as http://homeassistant.local:8123. The app may be connected to
  // another one, for example with `https` over the internet.
  readonly atHome: string;
  readonly certificate?: string;
  // A few letters of his own, a to z and 0 to 9. The app keeps them, to find his things again.
  readonly mark: string;
  // What people see in Home Assistant, such as "Boopler (Kitchen)".
  readonly title: string;
  // At least one.
  readonly devices: readonly Device[];
  readonly language: keyof typeof texts;
};
export type Connected = {
  readonly skill: Skill;
  // Goes to him as `sign-in home-assistant`, and nowhere else.
  readonly secret: string;
};

// After people have picked other devices. His address and his secret stay the same. Gives back what goes into his new
// package: he can only use a scene or a group if people have picked everything that's in it.
export const allowDevices = async (
  link: HomeLink,
  { mark, title, devices }: Pick<Connecting, "mark" | "title" | "devices">,
): Promise<readonly Device[]> => {
  const list = { input_select_id: nameOf(mark), name: title, options: listOf(devices) };
  await link.command("input_select/update", list);
  return whatHeMay(link, devices);
};

const addScript = async ({ command, request }: HomeLink, how: Connecting) => {
  const { mark, title, language } = how;
  const { status } = await request("POST", scriptAt(mark), scriptFor(mark, title, language));
  if (status !== 200) throw new HomeError(status === 401 ? "not-admin" : "failed");
  // Home Assistant only loads it after its answer. If it never does, somebody has set it up without this file.
  for (let tries = 0; tries < triesForScript; tries += 1) {
    const script = { entity_id: `script.${nameOf(mark)}` };
    if (await command("script/config", script).catch(() => undefined)) return;
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  throw new HomeError("no-scripts");
};

// Also if it wasn't there any more.
const isGone = (status: number) => [200, 400, 404].includes(status);

// Takes away everything that he has in Home Assistant. False if something is still there.
export const disconnectHome = async ({ command, request }: HomeLink, mark: string) => {
  const name = nameOf(mark);
  const registrations = rows(await command("config/device_registry/list"))
    .filter(({ identifiers }) =>
      rows(identifiers).some(
        (one) => inside(one, "0") === "mobile_app" && inside(one, "1") === name,
      ),
    )
    .flatMap(({ config_entries: entries }) => (Array.isArray(entries) ? entries : []));
  const answers = [];
  for (const entry of registrations)
    answers.push(await request("DELETE", `/api/config/config_entries/entry/${String(entry)}`));
  answers.push(await request("DELETE", scriptAt(mark)));
  const helpers = [];
  for (const kind of ["counter", "input_select"]) {
    await command(`${kind}/delete`, { [`${kind}_id`]: name }).catch(() => undefined);
    helpers.push(...rows(await command(`${kind}/list`)));
  }
  return answers.every(({ status }) => isGone(status)) && !helpers.some(({ id }) => id === name);
};

// Such as 2024.7.4.
const isTooOld = (version: unknown) => {
  const [year = 0, month = 0] = String(version).split(".").map(Number);
  return year * 100 + month < 2024_08;
};

export const connectHome = async (link: HomeLink, how: Connecting): Promise<Connected> => {
  const { command, request } = link;
  const { atHome, certificate, mark, title, devices } = how;
  const name = nameOf(mark);
  if (isTooOld(inside(await command("get_config"), "version"))) throw new HomeError("too-old");
  if (inside(await command("auth/current_user"), "is_admin") !== true)
    throw new HomeError("not-admin");
  try {
    // If he's connected already, this replaces it. Otherwise his things would be there twice.
    if (!(await disconnectHome(link, mark))) throw new HomeError("failed");
    const counter = { initial: 0, step: 1, restore: true };
    // Its first name becomes its ID. Afterwards it can have one for people.
    await command("counter/create", { name, ...counter });
    await command("counter/update", { counter_id: name, name: title, ...counter });
    await command("input_select/create", { name, options: listOf(devices) });
    const his = await allowDevices(link, how);
    await addScript(link, how);
    const { status, body } = await request("POST", "/api/mobile_app/registrations", {
      device_id: name,
      app_id: "ai.boopler",
      app_name: "Boopler",
      app_version: "1",
      device_name: title,
      manufacturer: "Peach Sword",
      model: "Boopler",
      os_name: "Boopler",
      os_version: "1",
      supports_encryption: true,
      app_data: {},
    });
    const [webhook, secret] = [text(inside(body, "webhook_id")), text(inside(body, "secret"))];
    if (!webhook || !secret) throw new HomeError(status === 404 ? "no-phone-apps" : "failed");
    const address = `${atHome.replace(/\/+$/, "")}/api/webhook/${webhook}`;
    return {
      skill: homeAssistant({ address, mark, devices: his, ...(certificate && { certificate }) }),
      secret,
    };
  } catch (error) {
    // Nothing by half.
    await disconnectHome(link, mark).catch(() => false);
    throw error instanceof HomeError ? error : new HomeError("failed");
  }
};
