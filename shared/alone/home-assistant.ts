import type { Skill, Tool } from "./skills.ts";

// Lights and everything else at home, through Home Assistant's way for phone apps. It's encrypted, also for homes
// without a certificate. ask-home.ts is his half, and connect-home.ts sets it up.
export type HomeAssistantRecipe = {
  readonly kind: "home-assistant";
  // Of his registration there. It's no secret, because nobody can do anything with it alone.
  readonly address: string;
  readonly tools: Readonly<Record<string, HomeTool>>;
};

// He doesn't have to know what it's for. So the app can give him new ones without a new firmware.
export type HomeTool = {
  // The script in Home Assistant that does it, and what he asks before, for the number of his message to it. Without
  // these two, he only asks.
  readonly script?: string;
  readonly number?: string;
  // What he asks for his answer to OpenAI, in Home Assistant's language for templates. In there, `call` is what OpenAI
  // wants, and `m` the number of his message to the script.
  readonly asks: string;
};

// One that people have picked.
export type Device = {
  // In Home Assistant, such as light.kitchen_lights.
  readonly id: string;
  readonly name: string;
  readonly room?: string;
  // Such as a door, or a group with one in it.
  readonly isOnlyToLookAt?: boolean;
  // It could be the freezer or the router, by its name, or because its name doesn't say anything, such as "Keller". So he can
  // switch it on, but never off (`itStaysOn`).
  readonly staysOn?: "runs" | "unclear";
  // What's in a group or a scene that people can't pick by itself, because Home Assistant hides it. It does that when
  // somebody makes one lamp of three bulbs. The app has to show these with it. Whoever picks it says yes to them as well,
  // but only in here.
  readonly parts?: readonly { readonly id: string; readonly name: string }[];
};

export const homeAssistantId = "home-assistant";
// What he has there has the same name everywhere: `boopler_` and a few letters of his own.
export const nameOf = (mark: string) => `boopler_${mark}`;

type Kind = {
  readonly word: string;
  // Without any, he only looks. The script in Home Assistant takes no others.
  readonly actions?: readonly string[];
  readonly values?: Readonly<Record<string, unknown>>;
};
const percent = { type: "integer", minimum: 0, maximum: 100 };
const onOff = ["turn_on", "turn_off"];
// What there is at home, by the first part of its ID, and what he may change about it. As in the shared device
// rules (`../connections/devices/plans.ts`), he never changes a lock or a water heater. Please don't open that up without a new decision.
// Fans and humidifiers he may change here, because he could with Home Assistant's own tools before, too.
export const kinds: Readonly<Record<string, Kind>> = {
  light: {
    word: "lights",
    actions: onOff,
    values: {
      brightness_pct: percent,
      brightness_step_pct: { type: "integer", description: "Brighter or, below 0, darker" },
      color_name: { type: "string", description: "In English, such as blue or warmwhite" },
      color_temp_kelvin: { type: "integer" },
    },
  },
  switch: { word: "switches", actions: onOff },
  climate: {
    word: "heating",
    actions: [...onOff, "set_temperature", "set_hvac_mode"],
    values: {
      temperature: {
        type: "number",
        description: "The new one, not the difference. Look up the one from now first",
      },
      hvac_mode: { type: "string" },
    },
  },
  cover: {
    word: "blinds",
    actions: ["open_cover", "close_cover", "stop_cover", "set_cover_position"],
    values: { position: { ...percent, description: "0 is closed" } },
  },
  media_player: {
    word: "speakers and TVs",
    actions: [...onOff, "media_play", "media_pause", "media_next_track", "volume_set"],
    values: { volume_level: { type: "number", minimum: 0, maximum: 1 } },
  },
  fan: {
    word: "fans",
    actions: [...onOff, "set_percentage"],
    values: { percentage: percent },
  },
  vacuum: { word: "vacuums", actions: ["start", "pause", "return_to_base"] },
  humidifier: {
    word: "humidifiers",
    actions: [...onOff, "set_humidity"],
    values: { humidity: percent },
  },
  scene: { word: "scenes", actions: ["turn_on"] },
  input_boolean: { word: "switches", actions: onOff },
  todo: {
    word: "to-do lists",
    actions: ["add_item", "update_item"],
    values: {
      item: { type: "string", description: "One thing on a list" },
      status: { enum: ["needs_action", "completed"] },
    },
  },
  water_heater: { word: "hot water" },
  lock: { word: "locks" },
  sensor: { word: "sensors" },
  binary_sensor: { word: "sensors" },
};
export const kindOf = (id: string) => id.split(".")[0] ?? "";
export const actionsOf = (names: readonly string[]) =>
  names.flatMap((kind) => (kinds[kind]?.actions ?? []).map((one) => `${kind}.${one}`));

const changeTool = "change_at_home";
const lookTool = "look_at_home";
// The voice knows by this name that people can tell him what has run out (abilitiesOf in ../v3-words.ts).
const listTool = "todo_lists_at_home";
const list = "todo";

export const its =
  "{% set its = [call.entity_id] if call.entity_id is string else call.entity_id | list %}";
// What people have picked is in a list in Home Assistant. There it holds for everything, also for what he asks.
export const picked = (mark: string) =>
  `{% set picked = state_attr('input_select.${nameOf(mark)}', 'options') or [] %}`;
// When somebody wants everything off, his AI calls for all of them, or for one after the other. Then some stay as they are:
// - what could be the freezer or the router (`itStaysOn`),
// - the heating, unless his AI says in the same call that people have asked for it by name, or for all of it (`asked_for`).
//   If it's wrong about that, nothing breaks, and he can switch it on again,
// - whatever can't be switched on and off, with an action for all kinds, such as blinds. Home Assistant would leave them
//   out as well, and not say so. If he refused everything because of a lock in there, his AI would try again in small pieces.
// He switches on what could be the freezer or the router, but never off, whatever his AI says that people have asked for.
// Without a computer, nobody can check that, and without the router, he couldn't even switch it on again. In the list in Home
// Assistant, each of them has a second line with this. **This rule goes away again once people can give a yes that no AI can
// give itself,** such as a press on him.
export const itStaysOn = " stays on";
// And a third one if nobody can tell from its name what's on it.
export const isUnclear = " is unclear";
export const forAllKinds = ["homeassistant.turn_on", "homeassistant.turn_off"];
export const switched = Object.keys(kinds).filter((kind) =>
  onOff.every((one) => kinds[kind]!.actions?.includes(one)),
);
export const byName = "by name";
export const allOfAKind = "all of a kind";
export const chosen = [
  "{% set for_all = call.action.startswith('homeassistant.') %}",
  "{% set goes_off = call.action.endswith('.turn_off') or call.hvac_mode == 'off' %}",
  `{% set is_named = call.asked_for == '${byName}' or call.asked_for == '${allOfAKind}' and not for_all %}`,
  "{% set left = namespace(ids=[]) %}{% for e in its if e in picked %}{% set kind = e.split('.')[0] %}",
  `{% if goes_off and (e ~ '${itStaysOn}') in picked or (for_all or goes_off) and kind == 'climate' and not is_named`,
  ` or for_all and kind not in ${JSON.stringify(switched)} %}{% set left.ids = left.ids + [e] %}{% endif %}{% endfor %}`,
  "{% set chosen = its | reject('in', left.ids) | list %}",
].join("");
// He has to have all of an answer before he can trust it, and he doesn't have much memory. So it's never longer than 3 KB,
// encrypted. That goes by bytes and not by letters, because a Greek or a Cyrillic one has two.
const mostBytes = 1_900;
const short = (asks: string) =>
  `{% set all %}${asks}{% endset %}{{ all.encode()[:${mostBytes}].decode(errors='ignore') }}`;
// What the AI hears when it hasn't worked, or not yet.
export const outcomes = {
  // Home Assistant only knows once the device has answered.
  busy: "It isn't done yet. The device is slow, or it can't be reached. It may still work, so say that you don't know yet.",
  // It was allowed, but Home Assistant couldn't do it.
  failed: "That didn't work. One of the values is wrong, or the device can't do that.",
  refused:
    "That wasn't done. It has to be one of the actions, for devices of its own kind, and only for those from the list that Boopler can change.",
} as const;
export const listOutcomes = {
  busy: "It isn't done yet. It may still work, so say that you don't know yet.",
  failed: "That didn't work.",
  refused: "That wasn't done.",
} as const;
// Home Assistant's own time in microseconds, so he needs no clock. But always more than the last number that the script has
// taken, also if that clock was ahead once. So an old message never counts again, whatever somebody does to the clock.
const numberFor = (mark: string) =>
  `{{ [(as_timestamp(now()) * 1000000) | int, states('counter.${nameOf(mark)}') | int(0) + 1] | max }}`;
// What the AI hears about those that stay as they are. Each kind needs its own reason, because one sentence for all of them
// together was wrong much more often in our evaluations. In its list of the devices, sentences like these
// would be read too early: with them, "Mach das Licht aus" switched off all lights at home in 8 of 10 tries.
export const reasons = {
  runs: "Boopler never switches these off, because they have to run all the time. Kindly say so, and that the user can do it by hand or in Home Assistant.",
  unclear: `Boopler never switches these off, because the name doesn't say what's on it, and it could be the freezer. Kindly say so, and that the user can do it by hand or in Home Assistant. With a name there such as "Cellar lamp", Boopler can do it, too.`,
  climate: "The heating isn't a part of everything, because a home without it gets cold.",
  moves:
    "These aren't a part of everything, because they move, and somebody could be in their way. Did the user ask for one by name? Then call this again right now, for that one alone, with an action of its own kind. If not, they stay as they are.",
  others: "These can't be switched on or off.",
} as const;
const left = [
  ["select('search', '^switch|^input') | reject('in', unclear)", reasons.runs],
  ["select('in', unclear)", reasons.unclear],
  ["select('search', '^climate')", reasons.climate],
  ["select('search', '^cover|^vacuum')", reasons.moves],
  ["reject('search', '^switch|^input|^climate|^cover|^vacuum')", reasons.others],
]
  .map(([which, why]) => `(left.ids | ${which} | list, ${JSON.stringify(why)})`)
  .join(", ");
const namesOf = (ids: string) =>
  `{% for e in ${ids} %} {{ state_attr(e, 'friendly_name') or e }}{{ '.' if loop.last else ',' }}{% endfor %}`;
// The script adds one to the number once everything has worked. The names are in there because the AI sometimes takes
// something else than what people meant. What stays as it is comes first, because a long answer gets cut off at its end.
const didItWork = (
  mark: string,
  ids: string,
  names: string,
  says: typeof outcomes | typeof listOutcomes,
) =>
  [
    `{% if c == m + 1 %}Done:${names}`,
    `{% for e in ${ids} if states(e) == 'unavailable' %} {{ e }} can't be reached right now.{% endfor %}`,
    `{% elif is_state('script.${nameOf(mark)}', 'on') %}${says.busy}`,
    `{% elif c == m %}${says.failed}{% else %}${says.refused}{% endif %}`,
  ].join("");
const count = (mark: string) => `{% set c = states('counter.${nameOf(mark)}') | int(0) %}`;
const howItWent = (mark: string) =>
  short(
    [
      its,
      picked(mark),
      chosen,
      `{% macro names(ids) %}${namesOf("ids")}{% endmacro %}`,
      count(mark),
      `{% set unclear = picked | select('search', '${isUnclear}$') | map('replace', '${isUnclear}', '') | list %}`,
      `{% for those, why in [${left}] if those %}Not changed:{{ names(those) }} {{ why }}\n{% endfor %}`,
      `{% if chosen or not left.ids %}${didItWork(mark, "chosen", "{{ names(chosen) }}", outcomes)}{% endif %}`,
    ].join(""),
  );
// Nothing on a list ever goes off. So this one is short, and the whole recipe stays below the 5 KB that he has for it.
const howTheListWent = (mark: string) =>
  short([its, count(mark), didItWork(mark, "its", namesOf("its"), listOutcomes)].join(""));

const facts = [
  "color_temp_kelvin",
  "rgb_color",
  "current_temperature",
  "temperature",
  "current_position",
  "percentage",
  "volume_level",
  "media_title",
  "media_artist",
  "current_humidity",
  "humidity",
];
const howItIs = (mark: string) =>
  short(
    [
      its,
      picked(mark),
      "{% for e in its %}{% if e in picked %}{{ e }}: {{ states(e, with_unit=True) }}",
      "{% if state_attr(e, 'brightness') %}, {{ (state_attr(e, 'brightness') / 2.55) | round }} %{% endif %}",
      `{% for a in ${JSON.stringify(facts)} if state_attr(e, a) is not none %}, {{ a }} {{ state_attr(e, a) }}{% endfor %}`,
      "{% else %}{{ e }} isn't in the list.{% endif %}\n{% endfor %}",
    ].join(""),
  );

const listed = (words: readonly string[]) =>
  words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
const unique = <T>(all: readonly T[]) => [...new Set(all)];

// First it writes down what people have said. Without that, it turned on the floor lamp ("Stehlampe") in 28 of 40 tries
// when somebody wanted a lava lamp ("Lavalampe") that isn't there. With it, and with "Empty if …" below, it was right in
// 81 of 81. Shorter words made it worse again, so please measure every change carefully.
const named = { type: "string", description: "What the person called it, in their own words" };
// Only for the heating (`chosen`). Without the second sentence, "the plug in the cellar" didn't find the one that's called
// "Keller" in 10 of 12 tries.
const askedFor = {
  type: "string",
  enum: [byName, allOfAKind, "a room", "everything"],
  description: "How the person asked for it. Another word for the same thing is by name, too",
};
const entityIds = {
  type: "array",
  items: { type: "string" },
  description:
    "IDs from the list of devices at home: all that are meant, and no others. Empty if what somebody names isn't in the list",
};

const kindsOf = (devices: readonly Device[]) =>
  unique(devices.map(({ id }) => kindOf(id))).filter((name) => kinds[name]);
const wordsOf = (names: readonly string[]) =>
  listed(unique(names.map((name) => kinds[name]!.word)));

// Those that he may change.
export const changeable = (devices: readonly Device[]) =>
  devices.filter(({ id, isOnlyToLookAt }) => !isOnlyToLookAt && kinds[kindOf(id)]?.actions);

// Calls an action of Home Assistant, with the values as it knows them itself.
const toolThat = (
  name: string,
  description: string,
  names: readonly string[],
  hasToAsk = false,
): Tool => {
  const general =
    names.length > 1 ? `, or for several kinds at once ${forAllKinds.join(", ")}` : "";
  return {
    name,
    description,
    parameters: {
      type: "object",
      properties: {
        named,
        ...(hasToAsk && { asked_for: askedFor }),
        action: { type: "string", description: `One of ${actionsOf(names).join(", ")}${general}` },
        entity_id: entityIds,
        ...Object.assign({}, ...names.map((kind) => kinds[kind]!.values)),
      },
      required: ["named", ...(hasToAsk ? ["asked_for"] : []), "action", "entity_id"],
    },
  };
};

// Without this, "Schalt die Gefriertruhe nicht aus" switched it off in 5 of 5 tries. Two examples in it made it worse again.
const onlyChanges =
  "Only call this for what the user wants changed right now, and never for what should stay as it is";
const toolsFor = (devices: readonly Device[]): readonly Tool[] => {
  const [changing, all] = [kindsOf(changeable(devices)), kindsOf(devices)];
  const [these, others] = [
    changing.filter((kind) => kind !== list),
    // There's nothing to see about a scene.
    all.filter((kind) => kind !== list && kind !== "scene"),
  ];
  return [
    ...(these.length > 0
      ? [
          toolThat(
            changeTool,
            `Switch or set things at home: ${wordsOf(these)}. ${onlyChanges}`,
            these,
            these.includes("climate"),
          ),
        ]
      : []),
    ...(changing.includes(list)
      ? [
          toolThat(
            listTool,
            "Put things on a shopping or to-do list at home, or cross them off. Boopler can't read what's on it",
            [list],
          ),
        ]
      : []),
    ...(others.length > 0
      ? [
          {
            name: lookTool,
            description: `Look up how things at home are right now: ${wordsOf(others)}.${others.includes("climate") ? " The heating also knows how warm it is in its room" : ""}`,
            parameters: {
              type: "object",
              properties: { named, entity_id: entityIds },
              required: ["named", "entity_id"],
            },
          },
        ]
      : []),
  ];
};

// By room, because that's how people talk about them.
const byRoom = (devices: readonly Device[]) =>
  [...Map.groupBy(devices, ({ room }) => room ?? "Without a room")]
    .map(([room, all]) => `${room}: ${all.map(({ id, name }) => `${id} = ${name}`).join("; ")}`)
    .join("\n");
const listOf = (devices: readonly Device[]) => {
  const changing = changeable(devices);
  const others = devices.filter((device) => !changing.includes(device));
  return [
    'These are all the devices at home, by room, each as its ID = its name. People often use another word for the same thing, such as "bedside light" for a "Nachttischlampe" or "TV" for a "Fernseher". Then take that one. But if they name something that really isn\'t in here, never take another one for it, also not a similar one. Say that there isn\'t one.',
    byRoom(changing),
    ...(others.length > 0
      ? [`Boopler can only look at these, and never change them:\n${byRoom(others)}`]
      : []),
  ].join("\n");
};

export const homeAssistant = ({
  address,
  mark,
  devices,
  certificate,
}: {
  // The one of his registration, as he reaches it at home.
  readonly address: string;
  readonly mark: string;
  readonly devices: readonly Device[];
  readonly certificate?: string;
}): Skill => {
  const tools = toolsFor(devices);
  return {
    id: homeAssistantId,
    tools,
    words: listOf(devices),
    recipe: {
      kind: "home-assistant",
      address,
      tools: Object.fromEntries(
        tools.map(({ name }) => [
          name,
          name === lookTool
            ? { asks: howItIs(mark) }
            : {
                script: nameOf(mark),
                number: numberFor(mark),
                asks: name === listTool ? howTheListWent(mark) : howItWent(mark),
              },
        ]),
      ),
    },
    ...(certificate && { certificate }),
  };
};
