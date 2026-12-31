// A made-up Google on this computer: its sign-in for our app, and its own servers for AIs with a calendar and a
// mailbox. They ask for a yes as Google's guide says. For what repeats, it does what Google's reference says:
// https://developers.google.com/workspace/calendar/api/guides/recurringevents

type Time = { date?: string | null; dateTime?: string | null; timeZone?: string };
type Event = {
  id: string;
  summary?: string;
  location?: string;
  description?: string;
  start: Time;
  end: Time;
  recurrence?: string[];
  attendees?: { self?: boolean; email: string; displayName?: string; responseStatus: string }[];
  conferenceData?: { conferenceId: string };
  colorId?: string;
  reminders?: unknown;
};
type Row = {
  event: Event;
  calendar: string;
  changed: Map<string, Partial<Event> | "cancelled">;
  // When somebody added or changed it.
  at: number;
  // Whether it's from somebody outside of the office.
  isOutside?: true;
};

// oxlint-disable-next-line typescript/no-explicit-any -- whatever an AI's program sends
type Args = Readonly<Record<string, any>>;
type Call = {
  readonly name: string;
  readonly arguments: Args;
  readonly requestState?: string;
  readonly inputResponses?: Readonly<
    Record<string, { action: string; content?: Record<string, string> }>
  >;
  readonly _meta?: Args;
};

const random = () => crypto.randomUUID().replaceAll("-", "");
const digest = (value: string) => new Bun.CryptoHasher("sha256").update(value).digest("base64url");
const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const dayMs = 86_400_000;

const at = ({ date, dateTime }: Time) =>
  date ? Date.parse(`${date}T00:00`) : Date.parse(dateTime!);
/** The same kind of time, some days later. */
const later = (time: Time, days: number): Time => {
  const move = (text: string) => {
    const [day = "", clock] = text.split("T");
    const date = new Date(Date.parse(`${day}T00:00Z`) + days * dayMs).toISOString().slice(0, 10);
    return clock === undefined ? date : `${date}T${clock}`;
  };
  return time.date ? { date: move(time.date) } : { ...time, dateTime: move(time.dateTime!) };
};
const stampOf = (time: Time) => new Date(at(time)).toISOString().replace(/[-:]|\.\d+/g, "");

const weekdays = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
/** On which days after the first one it repeats. */
const daysOf = ({ recurrence, start }: Event): readonly number[] => {
  const rule = new Map(
    recurrence?.[0]
      ?.replace("RRULE:", "")
      .split(";")
      .map((part) => part.split("=") as [string, string]),
  );
  if (!rule.size) return [0];
  const until = rule
    .get("UNTIL")
    ?.replace(/(\d{4})(\d\d)(\d\d)(T(\d\d)(\d\d)(\d\d)Z)?/, (...found) =>
      found[4]
        ? `${found[1]}-${found[2]}-${found[3]}T${found[5]}:${found[6]}:${found[7]}Z`
        : `${found[1]}-${found[2]}-${found[3]}T23:59`,
    );
  const last = until ? Date.parse(until) : at(start) + 400 * dayMs;
  const every = Number(rule.get("INTERVAL") ?? 1);
  const first = new Date(at(start));
  const monday = (first.getDay() + 6) % 7;
  const on = rule.get("BYDAY")?.split(",") ?? [weekdays[first.getDay()]!];
  const days = Array.from({ length: 400 }, (_, day) => day).filter((day) => {
    if (at(later(start, day)) > last) return false;
    if (rule.get("FREQ") === "DAILY") return day % every === 0;
    const week = Math.floor((monday + day) / 7);
    return week % every === 0 && on.includes(weekdays[(first.getDay() + day) % 7]!);
  });
  return days.slice(0, Number(rule.get("COUNT") ?? 400));
};

const json = (value: unknown, status = 200) => Response.json(value, { status });
const refused = (code: number, message: string, status = "", reason = "") =>
  json({ error: { code, message, status, details: [{ reason }] } }, code);

const mail = (id: string, date: string, sender: string, subject: string, text: string) => ({
  id,
  date: new Date(date).toISOString(),
  sender,
  subject,
  snippet: text.replace(/\s+/g, " ").slice(0, 60),
  plaintextBody: text,
  labelIds: ["INBOX"],
  toRecipients: ["ada@example.com"],
  addressDisplayNames: [
    { emailAddress: "bo@example.com", displayName: "Bo" },
    { emailAddress: "post@example.com", displayName: "Post" },
  ],
});

const zoneOffset = (time: number) => {
  const minutes = -new Date(time).getTimezoneOffset();
  const both = [Math.floor(Math.abs(minutes) / 60), Math.abs(minutes) % 60];
  return `${minutes < 0 ? "-" : "+"}${both.map((one) => String(one).padStart(2, "0")).join(":")}`;
};

const written = (time: Time): Time =>
  time.date ? time : { dateTime: `${time.dateTime!.slice(0, 19)}${zoneOffset(at(time))}` };

/** Google adds the offset, whatever it got. */
const shown = (event: Event, calendar: string) => ({
  ...event,
  start: written(event.start),
  end: written(event.end),
  organizer: { email: calendar, self: true },
});

const timesOf = ({ startTime, endTime, allDay }: Args) => {
  const time = (text: string): Time => (allDay ? { date: text.slice(0, 10) } : { dateTime: text });
  return startTime ? { start: time(startTime), end: time(endTime) } : {};
};

const coded = (part: object) => Buffer.from(JSON.stringify(part)).toString("base64url");

export const startGoogle = () => {
  const app = {
    id: `4711-${random()}.apps.googleusercontent.com`,
    secret: `GOCSPX-${random()}`,
  };
  // Whether our project has the services, how long it takes until a search knows about a change, how long Google
  // takes for an answer, for how many seconds a key is good, and what it says instead of giving out a new one.
  const now = {
    isEnabled: true,
    searchMs: 0,
    waitMs: 0,
    keySeconds: 3_599,
    noNewKey: undefined as readonly [status: number, error: string] | undefined,
    // The number of the account that somebody signs in with.
    account: "104837261",
    // In an office, Google wants a yes before he reads something. The administrator decides whether that's only for
    // what's from outside, and whether people can say "always".
    office: undefined as
      | { readonly asksAbout: "outside" | "all"; readonly canStay: boolean }
      | undefined,
    // When all calendars were changed the last time, if that's the same for all of them.
    updated: undefined as string | undefined,
    // What it says if he looks into one of these calendars by its address.
    problems: {} as Record<string, "busy" | "closed" | "wants a yes">,
  };
  // The tools that somebody has allowed from now on.
  const always = new Set<string>();
  const codes = new Map<string, URLSearchParams>();
  const access = new Map<string, readonly string[]>();
  const refresh = new Map<string, readonly string[]>();
  const seen = {
    renewals: 0,
    keysInAddresses: 0,
    questions: 0,
    // What somebody has allowed: the tool, where, and the words that he looked for.
    allowed: [] as string[],
    // Which tools he used, and who heard about a change.
    calls: [] as string[],
    sent: [] as string[],
  };
  const calendars = [
    { id: "ada@example.com", summary: "ada@example.com", accessRole: "owner" },
    { id: "family", summary: "Family", accessRole: "writer" },
    { id: "holidays", summary: "Holidays", accessRole: "reader" },
  ];
  const rows = new Map<string, Row>();
  const add = (calendar: string, event: Omit<Event, "id">) => {
    const row: Row = {
      event: { ...event, id: random() },
      calendar,
      changed: new Map(),
      at: Date.now(),
    };
    rows.set(row.event.id, row);
    return row;
  };
  add("holidays", {
    summary: "New Year",
    start: { date: "2027-01-01" },
    end: { date: "2027-01-02" },
  });

  /** Each appointment of a row, as Google shows it. */
  const single = ({ event, changed }: Row) =>
    daysOf(event).flatMap((days) => {
      if (!event.recurrence?.length) return [event];
      const start = later(event.start, days);
      const its = changed.get(stampOf(start));
      if (its === "cancelled") return [];
      const { recurrence: _, ...rest } = event;
      const id = `${event.id}_${stampOf(start)}`;
      const one = { ...rest, start, end: later(event.end, days), ...its, id };
      return [{ ...one, recurringEventId: event.id, originalStartTime: start }];
    });

  // Everything that this app may do, at once.
  const endAll = () => {
    access.clear();
    refresh.clear();
  };

  const signIn = async (request: Request, { origin, pathname, searchParams: asked }: URL) => {
    if (pathname === "/auth") {
      const link = (words: string, yes: string) =>
        `<a href="/answer?${asked}&yes=${yes}">${words}</a>`;
      const links = [link("Allow", "all"), link("Allow only one", "some"), link("Don't allow", "")];
      return new Response(
        `<!doctype html><title>Made-up Google</title><body style="font:20px system-ui;padding:3rem"><h1>Boopler wants to use your Google account.</h1>${links.join(" &nbsp; ")}`,
        {
          status: asked.get("client_id") === app.id ? 200 : 401,
          headers: { "content-type": "text/html" },
        },
      );
    }
    if (pathname === "/answer") {
      const back = new URL(asked.get("redirect_uri")!);
      back.searchParams.set("state", asked.get("state")!);
      back.searchParams.set("iss", "https://accounts.google.com");
      if (asked.get("yes")) {
        const code = random();
        codes.set(code, asked);
        back.searchParams.set("code", code);
      } else back.searchParams.set("error", "access_denied");
      return Response.redirect(back.href, 302);
    }
    if (pathname === "/token") {
      const form = new URLSearchParams(await request.text());
      const old = form.get("refresh_token");
      if (old) seen.renewals += 1;
      if (old && now.noNewKey) return json({ error: now.noNewKey[1] }, now.noNewKey[0]);
      const wrong = (words: string) =>
        json({ error: "invalid_client", error_description: words }, 401);
      if (form.get("client_id") !== app.id) return wrong("The OAuth client was not found.");
      if (form.get("client_secret") !== app.secret)
        return wrong("The provided client secret is invalid.");
      if (old) {
        const scopes = refresh.get(old);
        if (!scopes) return json({ error: "invalid_grant" }, 400);
        const key = random();
        access.set(key, scopes);
        // Google's refresh token stays the same.
        return json({ access_token: key, expires_in: now.keySeconds, scope: scopes.join(" ") });
      }
      const before = codes.get(form.get("code") ?? "");
      codes.delete(form.get("code") ?? "");
      if (before?.get("code_challenge") !== digest(form.get("code_verifier") ?? ""))
        return json({ error: "invalid_grant", error_description: "Malformed auth code." }, 400);
      const all = before.get("scope")!.split(" ");
      const scopes = before.get("yes") === "all" ? all : all.slice(1);
      const [key, again] = [random(), random()];
      access.set(key, scopes);
      // Only an app that asks for it stays signed in.
      const stays = before.get("access_type") === "offline";
      if (stays) refresh.set(again, scopes);
      return json({
        access_token: key,
        expires_in: now.keySeconds,
        scope: scopes.join(" "),
        ...(stays ? { refresh_token: again } : {}),
        ...(scopes.includes("openid")
          ? { id_token: [{ alg: "RS256" }, { sub: now.account }, {}].map(coded).join(".") }
          : {}),
      });
    }
    if (pathname === "/revoke") {
      endAll();
      return new Response(null, { status: 200 });
    }
    return new Response(`Nothing at ${origin}${pathname}`, { status: 404 });
  };

  const detailsOf = (args: Args) => {
    seen.sent.push(args.notificationLevel ?? "ALL");
    const given = {
      summary: args.summary,
      location: args.location,
      description: args.description,
      recurrence: args.recurrenceData,
    };
    // What a call leaves out stays as it is.
    return Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined));
  };

  class Refusal extends Error {}
  // What it has asked about, and for exactly which call.
  const questions = new Map<string, string>();
  const needsYes = (call: Call, words: string, canBeAlways = false) => {
    const { arguments: args, inputResponses, name, requestState = "" } = call;
    const its = JSON.stringify([name, args]);
    const said = inputResponses?.approval_choice;
    const choice = said?.action === "accept" ? said.content?.approval_choice : undefined;
    const isYes = choice === "ALLOW_ONCE" || (canBeAlways && choice === "ALLOW_TOOL_ALWAYS");
    if (isYes && questions.get(requestState) === its && questions.delete(requestState)) {
      if (choice === "ALLOW_TOOL_ALWAYS") always.add(name);
      const where = args.calendarId ?? args.messageId;
      seen.allowed.push([name, where, args.fullText?.toLowerCase()].filter(Boolean).join(" "));
      return;
    }
    seen.questions += 1;
    const state = random();
    questions.set(state, its);
    const more = canBeAlways ? ["ALLOW_TOOL_ALWAYS"] : [];
    const choices = {
      title: `Allow Boopler to use ${name}?`,
      enum: ["ALLOW_ONCE", ...more, "DENY_ONCE"],
    };
    const requestedSchema = { type: "object", properties: { approval_choice: choices } };
    const params = { mode: "form", message: words, requestedSchema };
    return {
      resultType: "input_required",
      inputRequests: { approval_choice: { method: "elicitation/create", params } },
      requestState: state,
    };
  };

  const asksToRead = (call: Call, isOutside: boolean) => {
    const { asksAbout, canStay } = now.office ?? {};
    if (!asksAbout || (asksAbout === "outside" && !isOutside)) return undefined;
    if (canStay && always.has(call.name)) return undefined;
    const from = isOutside ? "outside" : "inside";
    return needsYes(
      call,
      `Boopler wants to see something from ${from} your organization.`,
      canStay,
    );
  };

  const calendarTool = (call: Call) => {
    const { arguments: args, name } = call;
    if (name === "list_calendars")
      return (
        asksToRead(call, false) ?? {
          calendars: calendars.map(({ id, summary }) => ({ id, summary })),
        }
      );
    const calendar = args.calendarId ?? calendars[0]!.id;
    const its = calendars.find(({ id }) => id === calendar);
    if (!its) throw new Refusal("Not Found");
    const problem = now.problems[args.calendarId];
    if (problem === "closed") throw new Refusal("The caller does not have permission");
    if (problem === "busy") throw new Refusal("The service is currently unavailable.");
    const asks = problem === "wants a yes" && needsYes(call, "**A calendar**");
    if (asks) return asks;
    if (name === "list_events") {
      const [from, to] = [Date.parse(args.startTime), Date.parse(args.endTime)];
      const words = plain(args.fullText ?? "").split(" ");
      const events = [...rows.values()]
        .filter(
          (row) =>
            row.calendar === calendar && (!args.fullText || Date.now() - row.at >= now.searchMs),
        )
        .flatMap(single)
        .filter((event) => {
          const text = plain(`${event.summary} ${event.location} ${event.description}`);
          return (
            at(event.start) < to &&
            at(event.end) > from &&
            words.every((word) => text.includes(word))
          );
        })
        .toSorted((a, b) => at(a.start) - at(b.start))
        .slice(0, args.pageSize)
        .map((event) => shown(event, calendar));
      const isOutside = events.some(({ id }) => rows.get(id.split("_")[0]!)?.isOutside);
      const updated =
        now.updated ?? new Date(1_766_000_000_000 + calendars.indexOf(its)).toISOString();
      const { summary, accessRole } = its;
      return asksToRead(call, isOutside) ?? { summary, accessRole, updated, events };
    }
    const [rowId = "", stamp] = String(args.eventId ?? "").split("_");
    const row = rows.get(rowId);
    const find = () => (stamp ? single(row!).find(({ id }) => id === args.eventId) : row?.event);
    if (name !== "create_event" && (row?.calendar !== calendar || !find()))
      throw new Refusal("Not Found");
    if (name === "get_event")
      return asksToRead(call, row?.isOutside === true) ?? shown(find()!, calendar);
    if (its.accessRole === "reader")
      throw new Refusal("You need to have writer access to this calendar.");
    // Deleting always needs a yes, and so does whatever other people see.
    const isShared = calendar === "family" || find()?.attendees?.some(({ self }) => !self);
    const question =
      name === "delete_event" || isShared
        ? needsYes(call, `**${args.summary ?? find()?.summary}**`)
        : undefined;
    if (question) return question;
    if (name === "create_event")
      return shown(
        add(calendar, { ...detailsOf(args), ...timesOf(args) } as Event).event,
        calendar,
      );
    row!.at = Date.now();
    if (name === "delete_event") {
      seen.sent.push(args.notificationLevel ?? "ALL");
      const gone = shown(find()!, calendar);
      if (stamp) row!.changed.set(stamp, "cancelled");
      else rows.delete(rowId);
      return gone;
    }
    if (name !== "update_event") throw new Refusal(`Unknown tool: ${name}`);
    const changes = { ...detailsOf(args), ...timesOf(args) };
    if (stamp) {
      const earlier = row!.changed.get(stamp);
      row!.changed.set(stamp, { ...(earlier === "cancelled" ? {} : earlier), ...changes });
    } else Object.assign(row!.event, changes);
    return shown(find()!, calendar);
  };

  const dinner = "Hoi Ada\r\n\r\n\r\nkommst du am Samstag   zum Znacht? Grüsse, Bo";
  // Each list is a conversation, and the newest one comes first.
  const mails: ReturnType<typeof mail>[][] = [
    [
      {
        ...mail(
          "m2",
          "2026-12-28T17:05",
          "post@example.com",
          "Your parcel",
          "Hi Ada,\nyour parcel comes on Friday & needs a signature.",
        ),
        labelIds: ["INBOX", "UNREAD"],
      },
    ],
    [
      {
        ...mail("m1", "2026-12-27T09:30", "bo@example.com", "Samstag", dinner),
        attachments: [{ filename: "menu.pdf" }],
      } as ReturnType<typeof mail>,
      {
        ...mail("m3", "2026-12-27T10:00", "ada@example.com", "Re: Samstag", "Sehr gern!"),
        labelIds: ["SENT"],
      },
    ],
  ];
  const isFromOutside = ({ sender }: ReturnType<typeof mail>) => sender !== "ada@example.com";
  const mailTool = (call: Call) => {
    const { arguments: args, name } = call;
    if (name === "list_labels") return asksToRead(call, false) ?? { labels: [] };
    if (name === "get_message") {
      const found = mails.flat().find(({ id }) => id === args.messageId);
      if (!found) throw new Refusal("Requested entity was not found.");
      return asksToRead(call, isFromOutside(found)) ?? found;
    }
    if (name !== "search_threads") throw new Refusal(`Unknown tool: ${name}`);
    // As much of Gmail's search as an AI uses.
    const query = plain(args.query ?? "").replace(/newer_than:\S+|in:\S+|[()"]/g, " ");
    const fits = (one: ReturnType<typeof mail>) =>
      query.split(/\bor\b/).some((part) =>
        part
          .split(/\s+/)
          .filter(Boolean)
          .every((word) => {
            const [, field, value = ""] = /^(from|subject|is):(.*)$/.exec(word) ?? [];
            if (field === "is") return value !== "unread" || one.labelIds.includes("UNREAD");
            const from = plain(`${one.sender} ${one.sender === "bo@example.com" ? "Bo" : ""}`);
            if (field) return (field === "from" ? from : plain(one.subject)).includes(value);
            return `${from} ${plain(one.subject)} ${plain(one.snippet)}`.includes(word);
          }),
      );
    const found = mails.filter((messages) => messages.some(fits)).slice(0, args.pageSize);
    const question = asksToRead(call, found.flat().some(isFromOutside));
    if (question) return question;
    const threads = found.map((messages) => ({
      messageCount: messages.length,
      messages: messages.map((one) => ({ ...one, plaintextBody: undefined })),
    }));
    // Without any, Google leaves the list out.
    return threads.length ? { threads } : {};
  };

  /** Google's own server for AIs: each request stands for itself. The headers have to say the same as the body. */
  const answerTo = async (request: Request, api: string) => {
    const { method, params: call } = (await request.json()) as { method: string; params: Call };
    const { headers } = request;
    const { _meta: about = {} } = call;
    const { "io.modelcontextprotocol/protocolVersion": version } = about;
    const isSame =
      version === "2026-07-28" &&
      headers.get("mcp-protocol-version") === version &&
      headers.get("mcp-method") === method &&
      headers.get("mcp-name") === call.name;
    if (!isSame) return json({ error: { code: -32020, message: "Header mismatch" } }, 400);
    const scopes = access.get(headers.get("authorization")?.replace("Bearer ", "") ?? "");
    if (!scopes) {
      const words = "Request had invalid authentication credentials.";
      return json({ result: { isError: true, content: [{ type: "text", text: words }] } }, 401);
    }
    seen.calls.push(call.name);
    const reply = (said: object) => {
      const body = JSON.stringify({ jsonrpc: "2.0", id: 1, ...said });
      // It may answer in either way.
      return seen.calls.length % 2
        ? new Response(body, { headers: { "content-type": "application/json; charset=UTF-8" } })
        : new Response(`event: message\ndata: ${body}\n\n`, {
            headers: { "content-type": "text/event-stream" },
          });
    };
    const refuse = (message: string, reason = "") =>
      reply({
        result: {
          resultType: "complete",
          isError: true,
          content: [{ type: "text", text: message }],
          ...(reason ? { _meta: { "google.com/error": { message, details: [{ reason }] } } } : {}),
        },
      });
    const { "io.modelcontextprotocol/clientCapabilities": can } = about;
    if (!can?.elicitation)
      return reply({ error: { code: -32021, message: "This client can't ask for a yes." } });
    const needed =
      api === "mail"
        ? "gmail.readonly"
        : call.name === "list_calendars"
          ? "calendar.calendarlist.readonly"
          : "calendar.events";
    if (!scopes.includes(`https://www.googleapis.com/auth/${needed}`))
      return refuse("Insufficient scopes.", "ACCESS_TOKEN_SCOPE_INSUFFICIENT");
    try {
      const result = api === "mail" ? mailTool(call) : calendarTool(call);
      if ("inputRequests" in result) return reply({ result });
      const content = [{ type: "text", text: JSON.stringify(result) }];
      return reply({ result: { resultType: "complete", content, structuredContent: result } });
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return refuse(error.message);
    }
  };

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url);
      if ([...access.keys(), ...refresh.keys(), app.secret].some((key) => url.href.includes(key)))
        seen.keysInAddresses += 1;
      const [, api] = /^\/(calendar|mail)$/.exec(url.pathname) ?? [];
      if (!api) return signIn(request, url);
      await Bun.sleep(now.waitMs);
      if (!now.isEnabled)
        return refused(
          403,
          "Calendar MCP API has not been used in project 4711 before or it is disabled.",
          "PERMISSION_DENIED",
          "SERVICE_DISABLED",
        );
      return answerTo(request, api);
    },
  });
  const address = `http://127.0.0.1:${server.port}`;
  return {
    at: {
      page: `${address}/auth`,
      keys: `${address}/token`,
      end: `${address}/revoke`,
      calendar: `${address}/calendar`,
      mail: `${address}/mail`,
    },
    app,
    now,
    seen,
    mails,
    calendars,
    always,
    add,
    named: (summary: string) =>
      [...rows.values()].flatMap(({ event }) => (event.summary === summary ? [event] : [])),
    // Who may come to an appointment, for one that somebody else has invited to.
    invite: (summary: string, start: string, end: string) =>
      add("family", {
        summary,
        start: { dateTime: start },
        end: { dateTime: end },
        attendees: [
          { self: true, email: "ada@example.com", responseStatus: "declined" },
          { email: "bo@example.com", displayName: "Bo", responseStatus: "accepted" },
        ],
      }),
    endKeys: () => access.clear(),
    // Somebody removes the Boopler in their Google Account.
    endAll,
    // As if a newer version of the software needed one more than somebody has allowed.
    takeBack: (permission: string) => {
      for (const all of [access, refresh])
        for (const [key, scopes] of all)
          all.set(
            key,
            scopes.filter((one) => !one.endsWith(permission)),
          );
    },
    knownKeys: () => [...access.keys(), ...refresh.keys()],
    stop: () => server.stop(true),
  };
};
