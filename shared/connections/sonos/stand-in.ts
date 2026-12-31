/*
 * A made-up Sonos with four speakers, on this computer alone. `boopler/main.ts --made-up-sonos` starts it for the program.
 *
 * How it signs people in, its addresses, the names and fields of its tools and the shape of what it says about rooms and music are like
 * the real one's in December 2026: https://mcp.ws.sonos.com/.well-known/oauth-authorization-server and
 * https://github.com/ghchinoy/SonosFlow (`docs/official-mcp-tools.json` and its tests). The descriptions are our own. Nobody has written
 * down what the real one says after a change or a mistake, so that's a guess here.
 */

type Args = Readonly<Record<string, unknown>>;
type Track = { readonly name: string; readonly artist?: string; readonly album?: string };
type Player = {
  readonly name: string;
  readonly playerId: string;
  readonly capabilities: readonly string[];
  readonly models: readonly string[];
  volume: number;
  muted: boolean;
};
type Group = {
  groupId: string;
  players: Player[];
  isPlaying: boolean;
  /** Such as a radio station. */
  source?: { readonly name: string; readonly type: string } | undefined;
  tracks: readonly Track[];
  at: number;
  modes: Record<string, unknown>;
};
type Tool = {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly annotations?: Readonly<Record<string, unknown>>;
};

/** What Sonos says instead of doing it. */
class Refusal extends Error {}

const text = { type: "string" };
const number = { type: "integer" };
const yesOrNo = { type: "boolean" };
const several = { type: "array", items: text };
const musicService = {
  type: "string",
  enum: [
    "Amazon Music",
    "Apple Music",
    "Deezer",
    "Pandora",
    "Radio France",
    "Sonos Radio",
    "Spotify",
  ],
};
const volume = { type: "integer", minimum: 0, maximum: 100 };
const louder = { type: "integer", minimum: -100, maximum: 100 };

const tool = (
  name: string,
  description: string,
  properties: Readonly<Record<string, unknown>> = {},
  required: readonly string[] = [],
): Tool => ({
  name,
  description,
  inputSchema: { type: "object", properties, required },
  annotations: { readOnlyHint: name.startsWith("get_"), destructiveHint: false },
});
const group = { group_id: text };
const player = { player_id: text };
const household = { household_id: text };
const ofGroup = (name: string, description: string, more: Readonly<Record<string, unknown>> = {}) =>
  tool(name, description, { ...group, ...more }, ["group_id"]);
const play = (name: string, what: string, more: Readonly<Record<string, unknown>>) =>
  tool(name, `Plays ${what} on a group.`, { ...group, ...more, shuffle: yesOrNo }, [
    "group_id",
    Object.keys(more)[0]!,
    "shuffle",
  ]);

const tools: readonly Tool[] = [
  tool(
    "get_households_and_groups_and_players",
    "All rooms with their speakers, which of them play together, and the IDs that every other tool needs. Groups get new IDs when they change.",
  ),
  ofGroup("get_now_playing", "What's playing on a group."),
  ofGroup("get_group_volume", "How loud a group is."),
  tool("get_player_volume", "How loud one speaker is.", player, ["player_id"]),
  ofGroup("get_shuffle_repeat_crossfade", "In which order a group plays."),
  tool(
    "get_night_sound_and_speech_enhancement",
    "Whether a soundbar keeps quiet at night, and makes voices clearer.",
    player,
    ["player_id"],
  ),
  tool("get_registered_music_services", "Which music services a home has.", household, [
    "household_id",
  ]),
  tool("get_sonos_favorites", "The favorites of a home.", household, ["household_id"]),
  tool("get_sonos_playlists", "The Sonos playlists of a home.", household, ["household_id"]),
  ofGroup("pause", "Stops the music on a group."),
  ofGroup("resume", "Goes on with the music on a group."),
  ofGroup("skip_to_next_track", "Goes to the next song on a group."),
  ofGroup("skip_to_previous_track", "Goes back to the last song on a group."),
  ofGroup("seek", "Goes to another place in the song.", {
    position_millis: number,
    delta_millis: number,
  }),
  tool("set_group_volume", "Sets how loud a group is.", { ...group, volume }, [
    "group_id",
    "volume",
  ]),
  tool(
    "adjust_group_volume",
    "Makes a group louder or quieter.",
    { ...group, volume_delta: louder },
    ["group_id", "volume_delta"],
  ),
  tool("set_group_mute", "Makes a group silent, or not any more.", { ...group, muted: yesOrNo }, [
    "group_id",
    "muted",
  ]),
  tool("set_player_volume", "Sets how loud one speaker is.", { ...player, volume }, [
    "player_id",
    "volume",
  ]),
  tool(
    "adjust_player_volume",
    "Makes one speaker louder or quieter.",
    { ...player, volume_delta: louder },
    ["player_id", "volume_delta"],
  ),
  tool(
    "set_player_mute",
    "Makes one speaker silent, or not any more.",
    { ...player, muted: yesOrNo },
    ["player_id", "muted"],
  ),
  ofGroup("set_shuffle_repeat_crossfade", "Sets in which order a group plays.", {
    shuffle: yesOrNo,
    repeat: yesOrNo,
    repeat_one: yesOrNo,
    crossfade: yesOrNo,
  }),
  tool(
    "set_night_sound_and_speech_enhancement",
    "Makes a soundbar quiet at night, or voices clearer.",
    { ...player, night_sound: yesOrNo, speech_enhancement: yesOrNo },
    ["player_id"],
  ),
  play("play_artist", "an artist", { artist: text, music_service: musicService }),
  play("play_album", "an album", { album: text, artist: text, music_service: musicService }),
  play("play_playlist", "a playlist of a music service", {
    playlist: text,
    personal: yesOrNo,
    music_service: musicService,
  }),
  play("play_sonos_favorite", "a favorite", { favorite_id: text }),
  play("play_sonos_playlist", "a Sonos playlist", { playlist_id: text }),
  tool(
    "play_track",
    "Plays a song on a group.",
    { ...group, track: text, artist: text, album: text, music_service: musicService },
    ["group_id", "track"],
  ),
  ofGroup("play_radio", "Plays a radio station on a group.", {
    radio_name: text,
    call_sign: text,
    frequency: text,
    location: text,
    music_service: musicService,
  }),
  ofGroup("play_station", "Plays endless music that sounds like something, on a group.", {
    station_name: text,
    artist: text,
    track: text,
    music_service: musicService,
  }),
  tool(
    "play_player_line_in",
    "Plays what's plugged into a speaker on a group.",
    { ...group, source_player_id: text },
    ["group_id", "source_player_id"],
  ),
  tool(
    "add_players_to_group",
    "Lets more speakers play together with a group.",
    { ...group, player_ids: several },
    ["group_id", "player_ids"],
  ),
  tool(
    "remove_players_from_group",
    "Takes speakers out of a group.",
    { ...group, player_ids: several },
    ["group_id", "player_ids"],
  ),
  tool(
    "move_audio_to_players",
    "Moves what's playing on a group to other speakers.",
    { source_group_id: text, destination_player_ids: several },
    ["source_group_id", "destination_player_ids"],
  ),
];

const householdId = "Sonos_madeUp0aB1cD2eF3gH4iJ5kL6mN.oP7qR8sT9uV0wX1yZ2aB";
const favorites = [
  { name: "Dinner", id: "4" },
  { name: "Morning coffee", id: "7" },
];
const playlists = [{ name: "Road trip", id: "0" }];

const isHome = (id: unknown) => {
  if (id !== householdId) throw new Refusal(`No household has the ID ${String(id)}.`);
};
const within = (value: number) => Math.max(0, Math.min(100, Math.round(value)));
const loudness = (its: readonly Player[]) => ({
  volume: Math.round(its.reduce((sum, one) => sum + one.volume, 0) / its.length),
  muted: its.every((one) => one.muted),
});
const three = (artist: string, album: string): readonly Track[] =>
  ["First song", "Second song", "Third song"].map((name) => ({ name, artist, album }));

/** The home, and what it does with each tool. */
const createHome = (rooms: readonly string[]) => {
  let changes = 0;
  const nextId = (first: Player) => `${first.playerId}:${3_084_520_187 + (changes += 1) * 7}`;
  const groups: Group[] = rooms.map((name, index) => {
    const its: Player = {
      name,
      playerId: `RINCON_7828CA${(0x1e_4b_d0 + index * 0x35).toString(16).toUpperCase()}01400`,
      // The second one stands below the TV.
      capabilities: index === 1 ? ["PLAYBACK", "HT_PLAYBACK"] : ["PLAYBACK"],
      models: index === 1 ? ["Arc Ultra", "Sub 4"] : ["Era 100"],
      volume: 20 + index * 5,
      muted: false,
    };
    return {
      groupId: nextId(its),
      players: [its],
      isPlaying: false,
      tracks: [],
      at: 0,
      modes: { shuffle: false, repeat: false, repeatOne: false, crossfade: false },
    };
  });
  const players = () => groups.flatMap((one) => one.players);
  const groupAt = (id: unknown) => {
    const found = groups.find((one) => one.groupId === id);
    if (!found) throw new Refusal(`No group has the ID ${String(id)}. Groups may have changed.`);
    return found;
  };
  const playerAt = (id: unknown) => {
    const found = players().find((one) => one.playerId === id);
    if (!found) throw new Refusal(`No player has the ID ${String(id)}.`);
    return found;
  };
  const setGroup = (its: Group, to: number) => {
    const before = loudness(its.players).volume;
    for (const one of its.players) {
      one.volume = before ? within((one.volume * to) / before) : within(to);
      one.muted = false;
    }
  };
  const start = (its: Group, tracks: readonly Track[], source?: Group["source"]) => {
    Object.assign(its, { tracks, source, at: 0, isPlaying: true });
  };
  /** Takes them out of where they are. Whatever that was goes on without them. */
  const takeOut = (moving: readonly Player[]) => {
    for (const one of groups.slice()) {
      const rest = one.players.filter((its) => !moving.includes(its));
      if (rest.length === one.players.length) continue;
      if (!rest.length) groups.splice(groups.indexOf(one), 1);
      else Object.assign(one, { players: rest, groupId: nextId(rest[0]!) });
    }
  };
  const alone = (its: Player): Group => ({
    groupId: nextId(its),
    players: [its],
    isPlaying: false,
    tracks: [],
    at: 0,
    modes: {},
  });
  const listed = (ids: unknown) => {
    if (!Array.isArray(ids) || !ids.length) throw new Refusal("Which players?");
    return ids.map(playerAt);
  };

  const does: Record<string, (args: Args) => unknown> = {
    get_households_and_groups_and_players: () => [
      {
        name: "Home",
        householdId,
        groups: groups.map((one) => ({
          groupId: one.groupId,
          playbackState: one.isPlaying ? "PLAYBACK_STATE_PLAYING" : "PLAYBACK_STATE_IDLE",
          players: one.players.map(({ name, playerId, capabilities, models }) => ({
            name,
            playerId,
            capabilities,
            devices: models.map((modelDisplayName) => ({ modelDisplayName })),
          })),
        })),
      },
    ],
    get_now_playing: ({ group_id }) => {
      const { at, source, tracks } = groupAt(group_id);
      return {
        ...(source ? { container: source } : {}),
        ...(tracks[at] ? { currentTrack: { ...tracks[at], service: "Spotify" } } : {}),
        ...(tracks[at + 1] ? { nextTrack: tracks[at + 1] } : {}),
      };
    },
    get_group_volume: ({ group_id }) => loudness(groupAt(group_id).players),
    get_player_volume: ({ player_id }) => loudness([playerAt(player_id)]),
    get_shuffle_repeat_crossfade: ({ group_id }) => groupAt(group_id).modes,
    get_night_sound_and_speech_enhancement: ({ player_id }) => {
      playerAt(player_id);
      return { nightSound: false, speechEnhancement: false };
    },
    get_registered_music_services: ({ household_id }) => {
      isHome(household_id);
      return [{ name: "Spotify" }, { name: "Sonos Radio" }];
    },
    get_sonos_favorites: ({ household_id }) => {
      isHome(household_id);
      return favorites;
    },
    get_sonos_playlists: ({ household_id }) => {
      isHome(household_id);
      return playlists;
    },
    pause: ({ group_id }) => {
      groupAt(group_id).isPlaying = false;
    },
    resume: ({ group_id }) => {
      const its = groupAt(group_id);
      if (!its.tracks.length && !its.source) throw new Refusal("There's nothing to go on with.");
      its.isPlaying = true;
    },
    skip_to_next_track: ({ group_id }) => {
      const its = groupAt(group_id);
      if (!its.tracks[its.at + 1]) throw new Refusal("There's no next track.");
      its.at += 1;
    },
    skip_to_previous_track: ({ group_id }) => {
      const its = groupAt(group_id);
      its.at = Math.max(0, its.at - 1);
    },
    seek: ({ group_id }) => {
      groupAt(group_id);
    },
    set_group_volume: ({ group_id, volume: to }) => setGroup(groupAt(group_id), Number(to)),
    adjust_group_volume: ({ group_id, volume_delta }) => {
      const its = groupAt(group_id);
      setGroup(its, loudness(its.players).volume + Number(volume_delta));
    },
    set_group_mute: ({ group_id, muted }) => {
      for (const one of groupAt(group_id).players) one.muted = muted === true;
    },
    set_player_volume: ({ player_id, volume: to }) => {
      playerAt(player_id).volume = within(Number(to));
    },
    adjust_player_volume: ({ player_id, volume_delta }) => {
      const its = playerAt(player_id);
      its.volume = within(its.volume + Number(volume_delta));
    },
    set_player_mute: ({ player_id, muted }) => {
      playerAt(player_id).muted = muted === true;
    },
    set_shuffle_repeat_crossfade: ({ group_id, repeat_one, ...modes }) => {
      const its = groupAt(group_id);
      Object.assign(its.modes, modes, repeat_one === undefined ? {} : { repeatOne: repeat_one });
    },
    set_night_sound_and_speech_enhancement: ({ player_id }) => {
      if (!playerAt(player_id).capabilities.includes("HT_PLAYBACK"))
        throw new Refusal("This player has no such setting.");
    },
    play_artist: ({ group_id, artist }) =>
      start(groupAt(group_id), three(String(artist), "Best of")),
    play_album: ({ group_id, album, artist }) =>
      start(groupAt(group_id), three(String(artist ?? "Somebody"), String(album)), {
        name: String(album),
        type: "album",
      }),
    play_playlist: ({ group_id, playlist }) =>
      start(groupAt(group_id), three("Several", "Several"), {
        name: String(playlist),
        type: "playlist",
      }),
    play_sonos_favorite: ({ group_id, favorite_id }) => {
      const found = favorites.find(({ id }) => id === favorite_id);
      if (!found) throw new Refusal(`No favorite has the ID ${String(favorite_id)}.`);
      start(groupAt(group_id), three("Several", "Several"), { name: found.name, type: "playlist" });
    },
    play_sonos_playlist: ({ group_id, playlist_id }) => {
      const found = playlists.find(({ id }) => id === playlist_id);
      if (!found) throw new Refusal(`No playlist has the ID ${String(playlist_id)}.`);
      start(groupAt(group_id), three("Several", "Several"), { name: found.name, type: "playlist" });
    },
    play_track: ({ group_id, track, artist }) =>
      start(groupAt(group_id), [
        { name: String(track), ...(artist ? { artist: String(artist) } : {}) },
      ]),
    play_radio: ({ group_id, radio_name, call_sign, frequency }) => {
      const its = groupAt(group_id);
      const name = radio_name ?? call_sign ?? frequency;
      if (!name) throw new Refusal("Pass radio_name, call_sign, or frequency.");
      start(its, [], { name: String(name), type: "radio" });
    },
    play_station: ({ group_id, station_name, artist, track }) => {
      const its = groupAt(group_id);
      const [seed, ...more] = [station_name, artist, track].filter(Boolean);
      if (!seed || more.length) throw new Refusal("Pass one of station_name, artist, or track.");
      start(its, three(String(artist ?? "Several"), "Several"), {
        name: `${String(seed)} Radio`,
        type: "station",
      });
    },
    play_player_line_in: ({ group_id, source_player_id }) => {
      groupAt(group_id);
      playerAt(source_player_id);
      throw new Refusal("This player has no line-in.");
    },
    add_players_to_group: ({ group_id, player_ids }) => {
      const its = groupAt(group_id);
      const added = listed(player_ids).filter((one) => !its.players.includes(one));
      takeOut(added);
      Object.assign(its, { players: [...its.players, ...added], groupId: nextId(its.players[0]!) });
    },
    remove_players_from_group: ({ group_id, player_ids }) => {
      const its = groupAt(group_id);
      const leaving = listed(player_ids);
      for (const one of leaving)
        if (!its.players.includes(one)) throw new Refusal(`${one.name} isn't in this group.`);
      takeOut(leaving);
      groups.push(...leaving.map(alone));
    },
    move_audio_to_players: ({ source_group_id, destination_player_ids }) => {
      const its = groupAt(source_group_id);
      const to = listed(destination_player_ids);
      const left = its.players.filter((one) => !to.includes(one));
      takeOut(to.filter((one) => !its.players.includes(one)));
      Object.assign(its, { players: to, groupId: nextId(to[0]!) });
      groups.push(...left.map(alone));
    },
  };
  return { does, groups, players };
};

const page = `<!doctype html><meta name="viewport" content="width=device-width"><title>Made-up Sonos</title>
<style>body{font:20px system-ui;background:#111;color:#eee;display:grid;gap:2rem;grid-template-columns:repeat(auto-fit,minmax(14rem,1fr));padding:3rem}div{padding:1.5rem;border-radius:1rem;background:#1d1d1d}small{opacity:.7}</style>
<body></body><script>setInterval(async()=>{const l=await(await fetch("/speakers")).json();document.body.innerHTML=l.map(x=>"<div><b>"+x.rooms.map(r=>r.name+" <small>"+(r.muted?"muted":r.volume+" %")+"</small>").join("<br>")+"</b><p>"+(x.isPlaying?"♫ ":"")+(x.what||"Nothing")+"</p></div>").join("")},400)</script>`;

const random = () => crypto.randomUUID().replaceAll("-", "");
const digest = (value: string) => new Bun.CryptoHasher("sha256").update(value).digest("base64url");
const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(value, { status, headers });

export const startSonos = ({
  port = 0,
  rooms = ["Kitchen", "Living Room", "Bedroom", "Bathroom"],
  log = () => undefined,
}: {
  readonly port?: number;
  readonly rooms?: readonly string[];
  // Each tool that somebody uses here, and what came of it.
  readonly log?: (name: string, args: Args, answer: string) => void;
} = {}) => {
  const home = createHome(rooms);
  // What the check changes to see what happens then.
  const now = {
    // All of its tools. Sonos may change them at any time.
    tools,
    // What it answers to everything, such as 404 once it has ended this.
    status: undefined as number | undefined,
    keySeconds: 3_600,
    renews: true,
    // How long a list takes.
    listMs: 0,
  };
  const apps = new Map<string, string>();
  const codes = new Map<string, URLSearchParams>();
  const access = new Map<string, number>();
  const refresh = new Set<string>();
  // Everything that somebody wanted from it, one after the other: "list", or the name of a tool.
  const seen: string[] = [];

  const giveKeys = () => {
    const keys = { access_token: random(), token_type: "Bearer", expires_in: now.keySeconds };
    access.set(keys.access_token, Date.now() + now.keySeconds * 1_000);
    const refresh_token = random();
    refresh.add(refresh_token);
    return { ...keys, refresh_token };
  };

  const signIn = async (request: Request, { origin, pathname, searchParams: asked }: URL) => {
    const resource = `${origin}/mcp`;
    if (/^\/\.well-known\/oauth-protected-resource(\/mcp)?$/.test(pathname))
      return json({
        resource,
        authorization_servers: [origin],
        scopes_supported: ["playback-control-all", "partner-content:read"],
        bearer_methods_supported: ["header"],
      });
    if (pathname === "/.well-known/oauth-authorization-server")
      return json({
        issuer: origin,
        authorization_endpoint: `${origin}/mcp-oauth/authorize`,
        token_endpoint: `${origin}/mcp-oauth/token`,
        registration_endpoint: `${origin}/mcp-oauth/register`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        client_id_metadata_document_supported: true,
      });
    if (pathname === "/mcp-oauth/register") {
      const app = (await request.json()) as { redirect_uris: string[] };
      const client_id = random();
      apps.set(client_id, app.redirect_uris[0]!);
      return json({ ...app, client_id }, 201);
    }
    if (pathname === "/mcp-oauth/authorize") {
      const isKnown = apps.get(asked.get("client_id") ?? "") === asked.get("redirect_uri");
      if (!isKnown || !asked.get("code_challenge") || asked.get("resource") !== resource)
        return new Response("Sonos doesn't know this app.", { status: 400 });
      const answer = (yes: string) => `/mcp-oauth/answer?${asked}&yes=${yes}`;
      return new Response(
        `<!doctype html><title>Sign in</title><body style="font:20px system-ui;padding:3rem"><h1>Boopler wants to control your Sonos system.</h1><a href="${answer("1")}">Allow</a> &nbsp; <a href="${answer("0")}">Don't allow</a>`,
        { headers: { "content-type": "text/html" } },
      );
    }
    if (pathname === "/mcp-oauth/answer") {
      const back = new URL(asked.get("redirect_uri")!);
      back.searchParams.set("state", asked.get("state") ?? "");
      if (asked.get("yes") === "1") {
        const code = random();
        codes.set(code, asked);
        back.searchParams.set("code", code);
      } else back.searchParams.set("error", "access_denied");
      return Response.redirect(back.href, 302);
    }
    if (pathname !== "/mcp-oauth/token") return undefined;
    const form = new URLSearchParams(await request.text());
    // Both times, it wants to know for what the key is.
    if (form.get("resource") !== resource) return json({ error: "invalid_target" }, 400);
    if (form.get("grant_type") === "refresh_token")
      return now.renews && refresh.delete(form.get("refresh_token") ?? "")
        ? json(giveKeys())
        : json({ error: "invalid_grant" }, 400);
    const code = form.get("code") ?? "";
    const before = codes.get(code);
    codes.delete(code);
    const fits =
      before?.get("client_id") === form.get("client_id") &&
      before?.get("redirect_uri") === form.get("redirect_uri") &&
      before?.get("code_challenge") === digest(form.get("code_verifier") ?? "");
    return fits ? json(giveKeys()) : json({ error: "invalid_grant" }, 400);
  };

  const mcp = async (request: Request) => {
    const key = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
    // It doesn't say where to sign in.
    if (!((access.get(key) ?? 0) > Date.now()))
      return json({ error: "access_denied", error_description: "Invalid Token" }, 401, {
        "x-sonos-reason": '"Invalid Token"',
      });
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const { id, method, params } = (await request.json()) as {
      id?: number;
      method: string;
      params?: { name: string; arguments?: Args; protocolVersion?: string };
    };
    if (id === undefined) return new Response(null, { status: 202 });
    const reply = (result: unknown) => json({ jsonrpc: "2.0", id, result });
    if (method === "initialize")
      return reply({
        protocolVersion: params?.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "sonos-27mcp", title: "Sonos 27mcp", version: "1" },
      });
    if (method === "tools/list") {
      const list = now.tools;
      await Bun.sleep(now.listMs);
      seen.push("list");
      // As far as it's concerned, a list counts for an hour. Its terms are stricter.
      return reply({ tools: list, ttlMs: 3_600_000, cacheScope: "private" });
    }
    const does = method === "tools/call" && params ? home.does[params.name] : undefined;
    if (!does || !params || !now.tools.some(({ name }) => name === params.name))
      return json({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
    const args = params.arguments ?? {};
    let said: string;
    let isError = false;
    try {
      said = JSON.stringify(does(args) ?? { success: true });
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      said = error.message;
      isError = true;
    }
    seen.push(params.name);
    log(params.name, args, said);
    return reply({ content: [{ type: "text", text: said }], isError });
  };

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    fetch: async (request) => {
      const url = new URL(request.url);
      if (now.status) return new Response("Sonos", { status: now.status });
      if (url.pathname === "/mcp") return mcp(request);
      if (url.pathname === "/")
        return new Response(page, { headers: { "content-type": "text/html" } });
      if (url.pathname === "/speakers")
        return json(
          home.groups.map(({ at, isPlaying, players, source, tracks }) => ({
            rooms: players,
            isPlaying,
            what: [source?.name, tracks[at]?.name].filter(Boolean).join(": "),
          })),
        );
      return (await signIn(request, url)) ?? new Response("Not found", { status: 404 });
    },
  });
  return {
    address: `http://127.0.0.1:${server.port}`,
    mcpAt: `http://127.0.0.1:${server.port}/mcp`,
    now,
    seen,
    groups: home.groups,
    /** As after an hour. */
    endKeys: () => access.clear(),
    knownKeys: () => [...access.keys(), ...refresh],
    stop: () => server.stop(true),
  };
};

export type MadeUpSonos = ReturnType<typeof startSonos>;
