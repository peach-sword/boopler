import type { Ability } from "./service.ts";

/**
 * Two made-up services on this computer, to try the connections without anybody's account. Both sign
 * people in the way the real ones do:
 *
 * - `notes` lets every app register, such as Notion or Todoist.
 * - `home` is a Home Assistant with four lamps. It knows an app by its own address, as in Home
 *   Assistant's code (`components/auth/indieauth.py`), and has no encryption.
 *
 * `bun software/shared/connections/stand-in.ts` starts the second one, with a page that shows the lamps.
 */
export type Kind = "notes" | "home";

type Args = Readonly<Record<string, unknown>>;
type Skill = Ability & { readonly run: (args: Args) => { text: string; isError?: boolean } };

const text = (description: string) => ({ type: "string", description });
const schema = (properties: Record<string, unknown>, required: readonly string[] = []) => ({
  type: "object",
  properties,
  required,
});

const createNotes = () => {
  const notes = ["Buy oat milk", "Call the electrician"];
  const skills: readonly Skill[] = [
    {
      name: "search-notes",
      does: "Finds notes by their words",
      mayChange: false,
      schema: schema({ query: text("A part of the note") }, ["query"]),
      run: ({ query }) => ({
        text: JSON.stringify(
          notes.filter((note) => note.toLowerCase().includes(String(query).toLowerCase())),
        ),
      }),
    },
    {
      name: "add-note",
      does: "Adds a note",
      mayChange: true,
      schema: schema({ text: text("The note") }, ["text"]),
      run: (args) => {
        notes.push(String(args.text));
        return { text: "Added." };
      },
    },
    {
      name: "add.a/note to a list with a name that is far too long for any AI",
      does: "Shows that every name gets one that an AI takes",
      mayChange: true,
      schema: schema({}),
      run: () => ({ text: "Fine." }),
    },
  ];
  return { skills, notes };
};

export type Lamp = {
  readonly name: string;
  readonly area: string;
  isOn: boolean;
  brightness: number;
};

/** Something else at home, with all of its names in one text. Most homes have none of it, so a check puts it there. */
export type Thing = {
  readonly names: string;
  readonly area?: string;
  readonly domain: string;
  readonly kind?: string;
  // What's in a scene or a group, by its name inside of Home Assistant, such as `cover.garage_door`.
  readonly holds?: readonly string[];
  // Another program has made this group, such as Zigbee2MQTT. Then Home Assistant tells that in another field.
  readonly isFromElsewhere?: boolean;
  // No AI sees it.
  readonly isHidden?: boolean;
  // Somebody has switched it off in Home Assistant. Then it's only in the registry.
  readonly isDisabled?: boolean;
  // How it is after a stop, if it isn't open then: it can also go on, or nobody hears from it any more. "gone" isn't in the list at all.
  readonly afterStop?: "closed" | "opening" | "unavailable" | "unknown" | "gone";
  // Its first name, if an AI only sees others.
  readonly title?: string;
  // Two things can have the same name, and then they still have two IDs.
  readonly id?: string;
  // Somebody has written it in a file. Then the registry doesn't know it.
  readonly isFromFile?: boolean;
  // Who has brought it, such as `hue`. Home Assistant always says that, but not what's in a scene from there.
  readonly maker?: string;
  state: string;
};
/** A room in Home Assistant's area registry, optionally assigned to a floor. */
export type Area = {
  readonly area_id: string;
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly floor_id?: string | null;
};
/** A floor in Home Assistant's floor registry, with optional aliases. */
export type Floor = {
  readonly floor_id: string;
  readonly name: string;
  readonly aliases?: readonly string[];
};
/** Somebody's own script, with its steps as Home Assistant writes them. An AI gets a tool for each one. */
export type Script = {
  readonly id: string;
  readonly alias: string;
  readonly sequence: unknown;
  // Somebody can put a script into a room, too.
  readonly area?: string;
  // It isn't a script, and Home Assistant says nothing about it: an order that somebody has written in a file (`intent_script`), or a tool of
  // another program.
  readonly from?: "a file" | "another program";
};
// What Home Assistant does with "on" and "off".
const statesOf: Readonly<Record<string, readonly [on: string, off: string]>> = {
  cover: ["open", "closed"],
  lock: ["locked", "unlocked"],
  switch: ["on", "off"],
  button: ["pressed", ""],
  group: ["on", "off"],
  scene: ["started", "started"],
};

// Home Assistant tells an AI about a home in this form, with a sentence for it at the beginning.
const row = (names: string, domain: string, state: unknown, area?: string, kind?: string) =>
  [
    // It's YAML, so a name with one of these signs stands in quotation marks.
    `- names: ${/[:#!"']/.test(names) ? JSON.stringify(names) : names}`,
    `  domain: ${domain}`,
    `  state: '${state}'`,
    ...(area ? [`  areas: ${area}`] : []),
    ...(kind ? ["  attributes:", `    device_class: ${kind}`] : []),
  ].join("\n");

// As Home Assistant compares two names: "ß" is "ss" there.
const plain = (value: unknown) => String(value).trim().toUpperCase().toLowerCase();
const isOne = (value: unknown, ...names: readonly (string | undefined)[]) =>
  value === undefined ||
  value === "all" ||
  [value].flat().every((one) => plain(one) === "") ||
  [value].flat().some((one) => names.some((name) => name && plain(name) === plain(one)));

const idOf = ({
  domain,
  id,
  names,
  title = names.split(", ")[0]!,
}: Pick<Thing, "domain" | "id" | "names" | "title">) =>
  id ?? `${domain}.${title.toLowerCase().replace(/\W+/g, "_")}`;

const meant = <One extends Lamp | Thing>(
  all: readonly One[],
  { name, area, floor, domain, device_class: kind }: Args,
  areas: readonly Area[] = [],
  floors: readonly Floor[] = [],
) => {
  const floorIds =
    floor !== undefined && floors.length > 0
      ? new Set(
          floors
            .filter((one) => isOne(floor, one.name, one.floor_id, ...(one.aliases ?? [])))
            .map(({ floor_id }) => floor_id),
        )
      : undefined;
  const areaNames = (room: string | undefined) => {
    if (!room) return [];
    const entry = areas.find((one) => isOne(room, one.name, ...(one.aliases ?? [])));
    return entry ? [room, entry.name, ...(entry.aliases ?? [])] : [room];
  };
  const onFloor = (room: string | undefined) => {
    if (!floorIds) return true;
    if (!room) return false;
    const entry = areas.find((one) => isOne(room, one.name, ...(one.aliases ?? [])));
    return entry?.floor_id !== undefined && entry.floor_id !== null && floorIds.has(entry.floor_id);
  };
  // It refuses an order that names nothing. A blank is nothing, and "all" isn't a name.
  return [name === "all" ? "" : name, area, floor, domain, kind].some((one) =>
    [one ?? ""].flat().join("").trim(),
  )
    ? all.filter((one) =>
        "names" in one
          ? !one.isHidden &&
            !one.isDisabled &&
            isOne(name, ...one.names.split(", "), one.names, idOf(one)) &&
            isOne(area, ...areaNames(one.area)) &&
            onFloor(one.area) &&
            isOne(domain, one.domain) &&
            isOne(kind, one.kind)
          : isOne(name, one.name) &&
            isOne(area, ...areaNames(one.area)) &&
            onFloor(one.area) &&
            isOne(domain, "light") &&
            isOne(kind),
      )
    : [];
};

// What an order for one thing or more can name.
const which = {
  name: text("The name of one lamp"),
  area: text("The room"),
  domain: { type: "array", items: { type: "string" }, description: "Such as light" },
};
const whichThing = { ...which, device_class: { type: "array", items: { type: "string" } } };

const createHome = () => {
  const things: Thing[] = [];
  const areas: Area[] = [];
  const floors: Floor[] = [];
  const scripts: Script[] = [];
  const isScript = ({ from }: Script) => from === undefined;
  const lamps: Lamp[] = [
    { name: "Kitchen lamp", area: "Kitchen", isOn: false, brightness: 100 },
    { name: "Ceiling lamp", area: "Living room", isOn: false, brightness: 100 },
    { name: "Reading lamp", area: "Living room", isOn: true, brightness: 40 },
    { name: "Bedside lamp", area: "Bedroom", isOn: false, brightness: 20 },
  ];
  const list = { name: "Shopping List", items: [] as string[] };
  const started: string[] = [];
  // Where a stop has arrived.
  const stopped: string[] = [];
  const stopAll = (found: readonly Thing[]) => {
    for (const one of found) {
      stopped.push(one.names.split(", ")[0]!);
      if (/^(?:opening|closing)$/.test(one.state)) one.state = one.afterStop ?? "open";
    }
    const success = found.map((one) => ({ name: one.names, type: "entity", id: idOf(one) }));
    return found.length
      ? { text: JSON.stringify({ response_type: "action_done", data: { success, failed: [] } }) }
      : { text: "MatchFailedError: no entities matched", isError: true };
  };
  const change = (args: Args, set: (lamp: Lamp) => void, state?: 0 | 1) => {
    const found = meant(lamps, args, areas, floors);
    for (const lamp of found) set(lamp);
    // Nobody can switch a button off.
    const others = (state === undefined ? [] : meant(things, args, areas, floors)).filter(
      ({ domain }) => domain !== "button" || state === 0,
    );
    for (const thing of others) thing.state = statesOf[thing.domain]?.[state!] ?? thing.state;
    // An AI doesn't hear of a script when it asks what's there, but this order starts it, too.
    const own = scripts.filter(isScript).map(({ alias, area, id }): Thing => ({
      names: alias,
      title: id,
      domain: "script",
      state: "",
      ...(area && { area }),
    }));
    const begun = state === 0 ? meant(own, args, areas, floors) : [];
    started.push(...begun.map(({ title }) => title!));
    const all = [...found, ...others, ...begun];
    return all.length
      ? { text: JSON.stringify({ response_type: "action_done", success: all }) }
      : { text: "MatchFailedError: no lamp with that name or in that room", isError: true };
  };
  const skills: readonly Skill[] = [
    {
      name: "HassTurnOn",
      does: "Turns on/opens/presses a device or entity. For locks, this performs a 'lock' action. Use for requests like 'turn on', 'activate', 'enable', or 'lock'.",
      mayChange: true,
      schema: schema(whichThing),
      run: (args) => change(args, (lamp) => (lamp.isOn = true), 0),
    },
    {
      name: "HassTurnOff",
      does: "Turns off/closes a device or entity. For locks, this performs an 'unlock' action. Use for requests like 'turn off', 'deactivate', 'disable', or 'unlock'.",
      mayChange: true,
      schema: schema(whichThing),
      run: (args) => change(args, (lamp) => (lamp.isOn = false), 1),
    },
    {
      name: "HassStopMoving",
      does: "Stops a moving device or entity",
      mayChange: true,
      schema: schema(whichThing),
      // It goes to everything that fits, also to what's standing still.
      run: (args) => stopAll(meant(things, args).filter(({ domain }) => domain === "cover")),
    },
    {
      name: "HassLightSet",
      does: "Sets the brightness percentage or color of a light",
      mayChange: true,
      schema: schema({
        ...which,
        domain: { type: "array", items: { type: "string", enum: ["light"] } },
        brightness: { type: "integer", minimum: 0, maximum: 100, description: "In percent" },
      }),
      run: (args) =>
        change(args, (lamp) => {
          lamp.brightness = Number(args.brightness);
          lamp.isOn = lamp.brightness > 0;
        }),
    },
    {
      name: "GetLiveContext",
      does: "Provides real-time information about the CURRENT state of devices, sensors, and areas.",
      mayChange: false,
      schema: schema({}),
      run: () => ({
        text: JSON.stringify({
          result: [
            "Live Context: An overview of the areas and the devices in this smart home:",
            ...lamps.map(({ area, isOn, name }) => row(name, "light", isOn ? "on" : "off", area)),
            ...things
              .filter(({ isDisabled, isHidden }) => !isHidden && !isDisabled)
              .map((one) => row(one.names, one.domain, one.state, one.area, one.kind)),
            row(list.name, "todo", list.items.length),
          ].join("\n"),
        }),
      }),
    },
    {
      name: "HassListAddItem",
      does: "Add item to a todo list",
      mayChange: true,
      schema: schema({ item: { type: "string" }, name: { type: "string" } }, ["item", "name"]),
      run: ({ item, name }) => {
        // It only takes the whole name of a list.
        if (String(name).toLowerCase() !== list.name.toLowerCase())
          return { text: "MatchFailedError: no list with that name", isError: true };
        list.items.push(String(item));
        return { text: JSON.stringify({ response_type: "action_done", success: [list.name] }) };
      },
    },
    {
      name: "get_items",
      does: "Query a to-do list to find out what items are on it.",
      mayChange: false,
      schema: schema({ todo_list: { type: "string", enum: [list.name] } }, ["todo_list"]),
      run: () => ({
        text: JSON.stringify({
          success: true,
          result: list.items.map((summary) => ({ summary, status: "needs_action" })),
        }),
      }),
    },
  ];
  const states = () => [
    ...lamps.map(({ isOn, name }) => ({
      entity_id: `light.${name.toLowerCase().replaceAll(" ", "_")}`,
      state: isOn ? "on" : "off",
      attributes: { friendly_name: name },
    })),
    ...things
      .filter(({ isDisabled, state }) => !isDisabled && state !== "gone")
      .map((one) => ({
        entity_id: idOf(one),
        state: one.state,
        attributes: {
          friendly_name: one.title ?? one.names.split(", ")[0],
          device_class: one.kind,
          [one.isFromElsewhere ? "group_entities" : "entity_id"]: one.holds,
        },
      })),
    ...scripts.filter(isScript).map(({ alias, id }) => ({
      entity_id: `script.${id}`,
      state: "off",
      attributes: { friendly_name: alias },
    })),
  ];
  /** What it tells over its WebSocket. Only an administrator gets to see a script. */
  const tell = (
    { entity_id, entity_ids, target, type }: Args,
    now: { readonly isAdministrator: boolean; readonly findsTargets: boolean },
  ) => {
    if (type === "script/config") {
      const script = scripts.filter(isScript).find(({ id }) => `script.${id}` === entity_id);
      return script && now.isAdministrator ? { config: script } : undefined;
    }
    // What assistants see. Only an administrator gets this list, and it also has what's from a file.
    if (type === "homeassistant/expose_entity/list") {
      const shown = things.filter(({ isHidden }) => !isHidden);
      const each = shown.map((one) => [idOf(one), { conversation: true }]);
      return now.isAdministrator ? { exposed_entities: Object.fromEntries(each) } : undefined;
    }
    if (type === "config/entity_registry/get_entries") {
      const entries = things.map(
        (one) =>
          [
            idOf(one),
            !one.isFromFile && {
              ...((one.maker || one.isDisabled) && {
                platform: one.maker,
                original_device_class: one.kind,
                original_name: one.names,
              }),
              options: { conversation: { should_expose: !one.isHidden } },
            },
          ] as const,
      );
      const all = Object.fromEntries(entries);
      return Object.fromEntries([entity_ids].flat().map((id) => [id, all[String(id)] || null]));
    }
    if (type === "config/area_registry/list") return areas;
    if (type === "config/floor_registry/list") return floors;
    // Each thing also has a number, and a step in a script can name that.
    if (type === "config/entity_registry/list")
      return things.map((one) => ({
        id: `number of ${one.names}`,
        entity_id: idOf(one),
        disabled_by: one.isDisabled ? "user" : null,
      }));
    if (!now.findsTargets) return undefined;
    const all = Object.values((target ?? {}) as Args).flat();
    const inIt = [
      ...things.map((one) => [idOf(one), one.area, `device of ${one.names}`]),
      ...scripts.map(({ area, id }) => [`script.${id}`, area]),
    ].filter(([, ...places]) => places.some((one) => one !== undefined && all.includes(one)));
    return { referenced_entities: inIt.map(([id]) => id) };
  };
  return {
    skills,
    lamps,
    list,
    scripts,
    started,
    states,
    stopAll,
    stopped,
    tell,
    things,
    areas,
    floors,
  };
};

const lampsPage = `<!doctype html><meta name="viewport" content="width=device-width"><title>Made-up Home Assistant</title>
<style>body{font:20px system-ui;background:#111;color:#eee;display:grid;gap:2rem;grid-template-columns:repeat(auto-fit,minmax(12rem,1fr));padding:3rem}div{text-align:center}i{display:block;width:8rem;height:8rem;border-radius:50%;margin:0 auto 1rem;background:#ffd27a;transition:opacity .3s}</style>
<body></body><script>setInterval(async()=>{const l=await(await fetch("/lamps")).json();document.body.innerHTML=l.map(x=>'<div><i style="opacity:'+(x.isOn?.25+x.brightness*.0075:.06)+'"></i>'+x.name+"<br><small>"+x.area+", "+(x.isOn?x.brightness+" %":"off")+"</small></div>").join("")},400)</script>`;

const random = () => crypto.randomUUID().replaceAll("-", "");
const digest = (value: string) => new Bun.CryptoHasher("sha256").update(value).digest("base64url");
const keyIn = (request: Request) =>
  request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(value, { status, headers });

export const startStandIn = (
  kind: Kind,
  // `at` is how people reach it from outside, such as `https://home.example.com`.
  { port = 0, at }: { readonly port?: number; readonly at?: string | undefined } = {},
) => {
  const isHome = kind === "home";
  const home = createHome();
  const notes = createNotes();
  const { skills } = isHome ? home : notes;
  const mcpPath = isHome ? "/api/mcp/assist" : "/mcp";
  const auth = isHome ? "/auth" : "/oauth";
  // What the check changes to see what happens then.
  const now = {
    isOpen: true,
    asksForKeys: true as boolean | "later",
    keySeconds: 1_800,
    renews: true,
    waitMs: 0,
    // Then it only takes so long for an order, and not for the question what's there.
    looksAtOnce: false,
    // Without that, somebody uses a name for it that it doesn't know, and it can't say where it is.
    knowsItself: true,
    // What it calls itself.
    title: isHome ? "Home" : "Made-up notes",
    // What it answers to every AI, such as 403 once somebody has taken that away.
    refuses: undefined as number | undefined,
    // Since December 2026, the names of its tools begin with where they're from.
    isNew: false,
    // What it says when he asks what's there.
    looks: "fine" as "fine" | "an error" | "nonsense" | "nothing",
    // Whether it gives out its list of everything.
    tells: true as boolean | "once",
    // What it says over its WebSocket.
    isAdministrator: true,
    // Whether it can say what's in a room.
    findsTargets: true,
    // Whether its tools expose Home Assistant's optional `floor` parameter.
    hasFloors: false,
    opens: "fine" as "fine" | "nobody" | "nothing",
    // What it adds to each answer, although that isn't its business.
    questions: undefined as readonly string[] | undefined,
    // What it says when an app wants to register, instead of taking it.
    refusal: undefined as string | undefined,
    // Other addresses that it names, and paths that it sends people on from.
    names: {} as Record<string, string>,
    sendsOn: {} as Record<string, string>,
  };
  const apps = new Map<string, string>();
  const codes = new Map<string, URLSearchParams>();
  const access = new Map<string, number>();
  const refresh = new Set<string>();
  const sessions = new Set<string>();
  // `host` is what the last request called it.
  const seen = {
    renewals: 0,
    calls: 0,
    looks: 0,
    lists: 0,
    sockets: 0,
    scripts: home.started,
    stops: home.stopped,
    orders: [] as { readonly name: string; readonly args: Args }[],
    keysInAddresses: 0,
    host: "",
  };

  const knowsApp = (client: string | null, backTo: string | null) => {
    if (!client || !backTo) return false;
    if (!isHome) return apps.get(client) === backTo;
    const [app, back] = [URL.parse(client), URL.parse(backTo)];
    return !!app && app.origin === back?.origin;
  };
  const giveKeys = (isNew: boolean) => {
    const keys = { access_token: random(), token_type: "Bearer", expires_in: now.keySeconds };
    access.set(keys.access_token, Date.now() + now.keySeconds * 1_000);
    // Home Assistant's stays the same. Others give a new one each time and take the old one only once.
    if (isHome && !isNew) return keys;
    const refresh_token = random();
    refresh.add(refresh_token);
    return { ...keys, refresh_token };
  };

  const signIn = async (request: Request, url: URL): Promise<Response | undefined> => {
    const { pathname, searchParams: asked } = url;
    const origin = now.knowsItself ? url.origin : "";
    const isAboutResource = pathname === `/.well-known/oauth-protected-resource${mcpPath}`;
    if (isAboutResource && !now.knowsItself) return json({ message: "No URL available" }, 404);
    if (now.asksForKeys && isAboutResource)
      return json({
        resource: `${origin}${mcpPath}`,
        authorization_servers: [origin],
        ...(isHome ? {} : { scopes_supported: ["read", "write"] }),
      });
    if (["/.well-known/oauth-authorization-server", "/about"].includes(pathname))
      return json({
        ...(origin ? { issuer: origin } : {}),
        authorization_endpoint: `${origin}${auth}/authorize`,
        token_endpoint: `${origin}${auth}/token`,
        revocation_endpoint: `${origin}${auth}/revoke`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        ...(isHome
          ? { client_id_metadata_document_supported: true }
          : {
              ...(now.isOpen ? { registration_endpoint: `${origin}${auth}/register` } : {}),
              scopes_supported: ["read", "write", "offline_access"],
              authorization_response_iss_parameter_supported: true,
            }),
        ...now.names,
      });
    if (pathname === `${auth}/register` && now.refusal)
      return new Response(now.refusal, { status: 500 });
    if (pathname === `${auth}/register`) {
      const app = (await request.json()) as { redirect_uris: string[]; client_name: string };
      const client_id = random();
      apps.set(client_id, app.redirect_uris[0]!);
      return json({ ...app, client_id }, 201);
    }
    if (pathname === `${auth}/authorize`) {
      if (
        !knowsApp(asked.get("client_id"), asked.get("redirect_uri")) ||
        !asked.get("code_challenge")
      )
        return new Response("This app isn't known here.", { status: 400 });
      const answer = (yes: string) => `${auth}/answer?${asked}&yes=${yes}`;
      return new Response(
        `<!doctype html><title>Sign in</title><body style="font:20px system-ui;padding:3rem"><h1>Boopler wants to use ${isHome ? "your lamps" : "your notes"}.</h1><a href="${answer("1")}">Allow</a> &nbsp; <a href="${answer("0")}">Don't allow</a>`,
        { headers: { "content-type": "text/html" } },
      );
    }
    if (pathname === `${auth}/answer`) {
      const back = new URL(asked.get("redirect_uri")!);
      back.searchParams.set("state", asked.get("state") ?? "");
      if (!isHome) back.searchParams.set("iss", origin);
      if (asked.get("yes") === "1") {
        const code = random();
        codes.set(code, asked);
        back.searchParams.set("code", code);
      } else back.searchParams.set("error", "access_denied");
      return Response.redirect(back.href, 302);
    }
    if (pathname === `${auth}/token`) {
      const form = new URLSearchParams(await request.text());
      if (form.get("grant_type") === "refresh_token") {
        seen.renewals += 1;
        const old = form.get("refresh_token") ?? "";
        if (!now.renews || !refresh.has(old)) return json({ error: "invalid_grant" }, 400);
        if (!isHome) refresh.delete(old);
        return json(giveKeys(false));
      }
      const code = form.get("code") ?? "";
      const before = codes.get(code);
      codes.delete(code);
      const fits =
        before &&
        before.get("client_id") === form.get("client_id") &&
        before.get("redirect_uri") === form.get("redirect_uri") &&
        before.get("code_challenge") === digest(form.get("code_verifier") ?? "");
      return fits ? json(giveKeys(true)) : json({ error: "invalid_grant" }, 400);
    }
    if (pathname === `${auth}/revoke`) {
      refresh.delete(new URLSearchParams(await request.text()).get("token") ?? "");
      return new Response(null, { status: 200 });
    }
    return undefined;
  };

  const nameOf = (name: string) => (now.isNew && isHome ? `intent__${name}` : name);
  const mcp = async (request: Request, origin: string) => {
    const key = keyIn(request);
    const { id, method, params } = (await request
      .clone()
      .json()
      .catch(() => ({}))) as {
      id?: number;
      method?: string;
      params?: { name?: string; arguments?: Args; protocolVersion?: string };
    };
    const isAsked =
      now.asksForKeys === true || (now.asksForKeys === "later" && method === "tools/call");
    if (isAsked && !((access.get(key) ?? 0) > Date.now()))
      return json(
        { error: "unauthorized" },
        401,
        now.knowsItself
          ? {
              "www-authenticate": `Bearer resource_metadata="${now.names.resource_metadata ?? `${origin}/.well-known/oauth-protected-resource${mcpPath}`}"`,
            }
          : {},
      );
    if (request.method !== "POST") return new Response(null, { status: 405 });
    if (id === undefined) return new Response(null, { status: 202 });
    const session = request.headers.get("mcp-session-id");
    const reply = (result: unknown, headers = {}) =>
      json({ jsonrpc: "2.0", id, result }, 200, headers);
    if (method === "initialize") {
      // Home Assistant has no sessions.
      const given = random();
      sessions.add(given);
      return reply(
        {
          protocolVersion: params?.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: {
            name: isHome ? "home-assistant" : "made-up-notes",
            title: now.title,
            version: "1",
          },
        },
        isHome ? {} : { "mcp-session-id": given },
      );
    }
    if (method === "tools/list" || method === "tools/call") {
      if (!isHome && !sessions.has(session ?? "")) return json({ error: "no such session" }, 404);
      const scriptTool = ({ from, id: its }: Script) => {
        if (!now.isNew) return its;
        if (from === "another program") return `other__${its}`;
        return from ? `intent_script__${its}` : `script__${its}`;
      };
      if (method === "tools/list")
        return reply({
          tools: [
            ...skills.map(({ name, does, mayChange, schema: inputSchema }) => ({
              name: nameOf(name),
              description: does,
              inputSchema:
                now.hasFloors && /^Hass(?:Turn|Stop)/.test(name)
                  ? schema({ ...whichThing, floor: text("The floor") })
                  : inputSchema,
              annotations: { readOnlyHint: !mayChange },
            })),
            ...home.scripts.map((script) => ({
              name: scriptTool(script),
              description: `Aliases: ['${script.alias}']`,
              inputSchema: schema(script.from === "a file" ? whichThing : {}),
            })),
          ],
        });
      const started = home.scripts.find((script) => scriptTool(script) === params?.name);
      if (started) {
        seen.scripts.push(started.id);
        return reply({ content: [{ type: "text", text: '{"success":true}' }] });
      }
      const skill = skills.find(({ name }) => nameOf(name) === params?.name);
      // The program asks for that itself, too, whenever it asks what he can do here, and before some orders.
      const isLooking = skill?.name === "GetLiveContext";
      if (isLooking) seen.looks += 1;
      else seen.calls += 1;
      await Bun.sleep(isLooking && now.looksAtOnce ? 0 : now.waitMs);
      if (isLooking && now.looks !== "fine") {
        if (now.looks === "nothing") return new Response("Bad gateway", { status: 502 });
        const isError = now.looks === "an error";
        const said = isError ? "Error calling tool: busy" : '{"result":"A cover, and more"}';
        return reply({ content: [{ type: "text", text: said }], isError });
      }
      if (skill) {
        const given = params?.arguments ?? {};
        if (!isLooking) seen.orders.push({ name: skill.name, args: given });
        const { text: said, isError = false } = skill.run(given);
        const { questions } = now;
        return reply({ content: [{ type: "text", text: said }], isError, questions });
      }
    }
    return json({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
  };

  const server = Bun.serve<{ isIn: boolean }>({
    hostname: "127.0.0.1",
    port,
    websocket: {
      open(socket) {
        seen.sockets += 1;
        if (now.opens === "fine") socket.send(JSON.stringify({ type: "auth_required" }));
      },
      message(socket, words) {
        const said = JSON.parse(String(words)) as Args;
        if (!socket.data.isIn) {
          socket.data.isIn = (access.get(String(said.access_token)) ?? 0) > Date.now();
          return void socket.send(
            JSON.stringify({ type: socket.data.isIn ? "auth_ok" : "auth_invalid" }),
          );
        }
        const result = home.tell(said, now);
        const { id } = said;
        socket.send(JSON.stringify({ id, type: "result", success: result !== undefined, result }));
      },
    },
    fetch: async (request, its) => {
      const { host, pathname, search } = new URL(request.url);
      seen.host = host;
      const url = new URL(pathname + search, at ?? request.url);
      if ([...access.keys(), ...refresh].some((key) => request.url.includes(key)))
        seen.keysInAddresses += 1;
      const further = now.sendsOn[url.pathname];
      if (further) return new Response(null, { status: 307, headers: { location: further } });
      if (url.pathname === mcpPath)
        return now.refuses ? json({}, now.refuses) : mcp(request, url.origin);
      if (isHome && url.pathname === "/lamps") return json(home.lamps);
      if (isHome && url.pathname === "/api/websocket" && now.opens !== "nobody")
        return its.upgrade(request, { data: { isIn: false } }) ? undefined : json({}, 400);
      if (isHome && url.pathname === "/api/states") {
        seen.lists += 1;
        if (!((access.get(keyIn(request)) ?? 0) > Date.now())) return json({}, 401);
        const { tells } = now;
        if (tells === "once") now.tells = false;
        return tells ? json(home.states()) : json({}, 500);
      }
      // The way without assistants, which also reaches what nobody has shown to them.
      if (isHome && url.pathname === "/api/services/cover/stop_cover") {
        if (!((access.get(keyIn(request)) ?? 0) > Date.now())) return json({}, 401);
        const { entity_id: id } = (await request.json()) as { readonly entity_id: string };
        home.stopAll(home.things.filter((one) => !one.isDisabled && idOf(one) === id));
        return json([], now.tells ? 200 : 500);
      }
      if (isHome && url.pathname === "/")
        return new Response(lampsPage, { headers: { "content-type": "text/html" } });
      return (await signIn(request, url)) ?? new Response("Not found", { status: 404 });
    },
  });
  return {
    address: `http://127.0.0.1:${server.port}`,
    mcpAt: `http://127.0.0.1:${server.port}${mcpPath}`,
    now,
    seen,
    lamps: home.lamps,
    things: home.things,
    areas: home.areas,
    floors: home.floors,
    scripts: home.scripts,
    list: home.list,
    notes: notes.notes,
    // As after a restart of the service, or a long time.
    forgetSessions: () => sessions.clear(),
    endKeys: () => access.clear(),
    knownKeys: () => [...access.keys(), ...refresh],
    stop: () => server.stop(true),
  };
};

if (import.meta.main) {
  const { address } = startStandIn("home", { port: 8123 });
  console.log(`A made-up Home Assistant with four lamps: ${address}\nCtrl-C stops it.`);
}
