import {
  openCalendarTrial,
  type CalendarChallenge,
  type CreateRequest,
  type DeleteRequest,
  type LocalRange,
  type PreparedCalendarAction,
  type Refusal,
  type Speaker,
  type TrialOptions,
} from "./calendar.ts";
import {
  openBoundCalendar,
  type BoundAction,
  type DeleteRequest as BoundDeleteRequest,
  type UpdateRequest,
} from "./calendar-bound.ts";
import {
  createScopedShell,
  createWorkspaceNotesAdapter,
  desktopPlatformInventory,
  fetchScopedWeather,
  probeNativeClipboard,
  probeNativeOpen,
  readLocalClock,
  validateAllowedApp,
  validateClipboardText,
  validateReminderInput,
  type AllowedApp,
  type DesktopIntegrationStatus,
  type DesktopToolsOptions,
  type NotesAdapter,
} from "./desktop-tools.ts";
import {
  canonicalTool,
  connectMcpServer,
  McpSignInRefused,
  McpToolChanged,
  objectOf,
  type JsonObject,
  type McpConfig,
} from "./mcp-client.ts";
import { fieldProblem, opaqueTool, schemaShapeProblem } from "./mcp-review.ts";
import { fetchPublicPage, publicUrl, type PublicFetchTransport } from "./public-web.ts";
import { searchFailureWords } from "./web-search.ts";
import { createWorkspace, platformFolderBackend, type WorkspaceRoot } from "./workspace.ts";
import type { FolderBackend } from "./workspace-backend.ts";
import {
  openWorkspaceJournal,
  type JournalStatusSummary,
  type ReconcileReport,
  type WorkspaceJournal,
} from "./workspace-journal.ts";

export type ToolCall = {
  readonly name: string;
  readonly args: JsonObject;
  // Which piece of work wants it. Each one begins with new words from a person.
  readonly work?: string;
  // The earlier pieces of work whose question these words can answer, because the person has heard it.
  readonly answers?: readonly string[];
  // What he had said right before these words, for each piece of work that wants a yes, as far as they had surely heard it.
  readonly heard?: ReadonlyMap<string, string>;
  // What the person has said for this piece of work. Only for what has to be sure that a person means it, and it goes nowhere else.
  readonly words?: () => Promise<string | undefined>;
  // Nobody has said it right now: it's on a press, and a cushion can press, too.
  readonly isPress?: boolean;
};

export type Effect =
  | "read"
  | "write"
  | "delete"
  | "move"
  | "copy"
  | "rename"
  | "undo"
  | "send"
  | "open"
  | "shell";

export type ToolSource = "local" | "desktop" | "web" | "calendar" | "mcp";
export type ToolRisk = "read" | "write" | "destructive";

export type Field = {
  readonly name: string;
  readonly required?: boolean;
  readonly description?: string;
};

export type ToolDefinition = {
  readonly name: string;
  readonly effect: Effect;
  readonly source: ToolSource;
  readonly risk: ToolRisk;
  readonly reversible?: boolean;
  readonly server?: string;
  // For the voice: what this server is good for, in our own words instead of the names of all its tools.
  readonly inShort?: string;
  readonly description: string;
  // A JSON Schema.
  readonly parameters: JsonObject;
  // Without fields that confuse a small AI on this computer.
  readonly forSmall?: JsonObject;
};

// The hub's own tools take nothing but text.
type OwnTool = ToolDefinition & {
  readonly parameters: {
    readonly type: "object";
    readonly properties: Readonly<
      Record<string, { readonly type: "string"; readonly description?: string }>
    >;
    readonly required: readonly string[];
    readonly additionalProperties: false;
  };
};

export type ToolSummary = {
  readonly name: string;
  readonly description: string;
  readonly effect: Effect;
  readonly source: ToolSource;
  readonly risk: ToolRisk;
  readonly reversible?: boolean;
  readonly server?: string;
};

export type ConnectorSummary = {
  readonly id: string;
  readonly name: string;
  readonly source: ToolSource;
  readonly connected: boolean;
  readonly detail?: string;
};

export type McpPermission = {
  readonly tool: string;
  readonly effect: Effect;
  readonly description: string;
  readonly fields: readonly Field[];
  // Trusted connector code resolves and validates the selected resource and
  // enforces the connector's account and execution boundary.
  readonly authorize: (args: JsonObject) => string | undefined;
  // The reviewed tool's digest. The hub offers and calls the tool only while
  // the server still describes it exactly so.
  readonly contract?: string;
};

// How a request for a connector's tool ended. Safe to log: it names no
// connector, tool, account or words.
export type ConnectorOutcome =
  | "done"
  | "tool-error"
  | "failed"
  | "cancelled"
  | "not-connected"
  | "not-approved"
  | "other-account"
  | "revoked"
  | "sign-in-refused"
  | "changed";

export type PublicWeb = {
  // Missing for an AI that can't search. Pages and the weather work without it.
  readonly search?: ((query: string, signal: AbortSignal) => Promise<unknown>) | undefined;
  readonly fetchTransport?: PublicFetchTransport;
  readonly privateValues?: () => readonly string[];
};

// The bound provider account can differ from the conversation's own sign-in.
// Trusted host code names the provider account linked to that sign-in, if any.
// "trial" is the approved synthetic trial: labelled test events it created
// itself. "bound" is the normal Calendar on the one bound calendar.
export type HubCalendar = TrialOptions & {
  readonly linkedAccount?: (conversationAccount: string) => string | undefined;
  readonly mode?: "trial" | "bound";
  // Keeps a bound calendar's unsettled change across restarts.
  readonly pendingFile?: string;
};

export type HubOptions = {
  readonly workspaceRoots: readonly WorkspaceRoot[];
  // The directory-handle boundary for the roots; by default this system's.
  // null leaves the folder without one, so it is reported unavailable.
  readonly folderBackend?: FolderBackend | null;
  readonly protectedPaths?: readonly string[];
  readonly journalDir?: string;
  readonly journalMaxEntries?: number;
  readonly journalMaxBackupBytes?: number;
  readonly desktop?: DesktopToolsOptions;
  readonly connectors: readonly {
    readonly config: McpConfig;
    readonly allowed: readonly McpPermission[];
    // Trusted setup code checks the approval again before every connection.
    readonly mayConnect?: () => Promise<boolean>;
    // The conversation account that approved this connector. No other account's
    // conversation is offered its tools or can call them.
    readonly account?: string;
    // Whether the approval still stands; asked again right before each call.
    readonly stillApproved?: () => Promise<boolean>;
  }[];
  // The verified account this hub serves, when it's known at the start.
  // Otherwise useAccount names it later. Until then, no connector that belongs
  // to an account is started or connected.
  readonly account?: string;
  readonly onConnectorOutcome?: (outcome: ConnectorOutcome) => void;
  readonly calendar?: HubCalendar;
  readonly web?: PublicWeb;
  readonly timeZone?: string;
  readonly now?: () => number;
};

export type ConversationIdentity = {
  readonly deviceId: string;
  readonly conversationId: string;
  readonly route: "official" | "private";
  readonly account: string;
  readonly currentAccount: () => string | undefined;
};

// What a call came to, in words for the AI. It tells the person in its own words and their language.
export type ToolAnswer =
  | {
      readonly kind: "done";
      readonly results: readonly unknown[];
      readonly speak: string;
      // A part of it waits for the person's yes.
      readonly wantsYes?: boolean;
    }
  | {
      readonly kind: "blocked";
      readonly speak: string;
      readonly results?: readonly unknown[];
      // Nothing has happened yet. After the person's yes, the same call does it.
      readonly wantsYes?: boolean;
    };

type ToolRefusal = Error & { readonly butlerRefusal: true };

const toolRefusal = (speak: string): ToolRefusal =>
  Object.assign(new Error(speak), { butlerRefusal: true as const });

const isToolRefusal = (value: unknown): value is ToolRefusal =>
  value instanceof Error && "butlerRefusal" in value;

type Run = (args: JsonObject, signal: AbortSignal, speaker: Speaker) => Promise<unknown>;

type Registered = {
  readonly definition: OwnTool;
  readonly run: Run;
};

const riskForEffect = (effect: Effect): ToolRisk => {
  if (effect === "read") return "read";
  if (effect === "delete" || effect === "send" || effect === "shell") return "destructive";
  return "write";
};

const fields = (...names: string[]): Field[] => names.map((name) => ({ name, required: true }));

const toolDefinition = (
  toolName: string,
  effect: Effect,
  source: ToolSource,
  description: string,
  input: readonly Field[],
  extra?: { readonly reversible?: boolean; readonly server?: string },
): OwnTool => ({
  name: toolName,
  effect,
  source,
  risk: riskForEffect(effect),
  ...(extra?.reversible ? { reversible: true } : {}),
  ...(extra?.server ? { server: extra.server } : {}),
  description,
  parameters: {
    type: "object",
    properties: Object.fromEntries(
      input.map(({ name, description: desc }) => [
        name,
        { type: "string" as const, ...(desc ? { description: desc } : {}) },
      ]),
    ),
    required: input.filter(({ required }) => required).map(({ name }) => name),
    additionalProperties: false,
  },
});

const maxArgumentBytes = 32 * 1024;

// The call's arguments as the tool takes them, or a refusal that says what's wrong. An optional one
// that's empty counts as left out, because an AI often fills in every field.
const checkedArgs = ({ properties, required }: OwnTool["parameters"], args: unknown) => {
  const given = Object.entries(objectOf(args) ?? {}).filter(
    ([key, value]) =>
      required.includes(key) || !(value === null || (typeof value === "string" && !value.trim())),
  );
  const checked = Object.fromEntries(given);
  const missing = required.filter((key) => !Object.hasOwn(checked, key));
  if (missing.length) throw toolRefusal(`Nothing was done: ${missing.join(", ")} is missing.`);
  for (const [key, value] of given)
    if (
      !Object.hasOwn(properties, key) ||
      typeof value !== "string" ||
      (key !== "content" && !value.trim()) ||
      Buffer.byteLength(value) > maxArgumentBytes
    )
      throw toolRefusal(`Nothing was done: ${key} doesn't fit this tool.`);
  return Object.freeze(checked);
};

const str = (args: JsonObject, name: string) => args[name] as string;
const optStr = (args: JsonObject, name: string) =>
  typeof args[name] === "string" ? (args[name] as string) : undefined;

const maxChoices = 12;

// The one thing a call means. When several fit, the AI sees them and names one, or asks the person.
const theOne = <T>(matches: readonly T[], label: (match: T) => string): T => {
  if (matches.length === 1) return matches[0]!;
  if (!matches.length) throw toolRefusal("Nothing was done: nothing matches that.");
  const names = matches.slice(0, maxChoices).map((match, at) => `${at + 1}. ${label(match)}`);
  const more = matches.length > names.length ? `; and ${matches.length - names.length} more` : "";
  throw toolRefusal(`Nothing was done, because several match: ${names.join("; ")}${more}.`);
};

const bounded = (result: unknown) => {
  const text = JSON.stringify(result ?? null);
  if (Buffer.byteLength(text) > 64 * 1024) throw new Error("Tool response too large");
  return JSON.parse(text) as unknown;
};

const failedResult = (output: unknown) => {
  const value = objectOf(output);
  return (
    value?.ok === false ||
    value?.isError === true ||
    value?.outcome === "unknown" ||
    value?.outcome === "refused" ||
    value?.verified === false
  );
};

const answerOf = (output: unknown): ToolAnswer => {
  const value = bounded(output);
  const info = objectOf(value);
  const speak =
    typeof info?.speak === "string"
      ? info.speak
      : failedResult(value)
        ? "The tool could not complete the action."
        : typeof value === "string"
          ? value
          : JSON.stringify(value);
  return { kind: failedResult(value) ? "blocked" : "done", results: [value], speak };
};

const pageSummary = (page: { url: string; content: string; title?: string }) => {
  const opening = page.content.replace(/\s+/g, " ").trim().slice(0, 280);
  const { hostname } = new URL(page.url);
  return `${page.title ? `${page.title}. ` : ""}${opening || "The page has no readable text."} Source: ${hostname}.`;
};

const calendarRefusal = (code: string) =>
  code === "account-changed" || code === "account-mismatch"
    ? toolRefusal(
        "Google Calendar is not connected for this account. Connect it again on the desktop.",
      )
    : code === "too-many-matches"
      ? toolRefusal(
          "Not every matching event could be checked, so it isn't sure which one is meant. The full title and the day are needed.",
        )
      : code.endsWith("-outcome-unknown") || code === "pending-record-unreadable"
        ? toolRefusal(
            "It still isn't known whether the last calendar change went through, so no other change is made yet. The user should check it in Google Calendar.",
          )
        : toolRefusal(`Nothing was done (${code}).`);

const checkedCalendar = <T extends { readonly ok: true }>(result: Refusal | T): T => {
  if (!result.ok) throw calendarRefusal(result.code);
  return result;
};

const providerChallenge = (value: unknown): value is CalendarChallenge =>
  objectOf(value)?.outcome === "challenge" && typeof objectOf(value)?.respond === "function";

const blocked = (speak = "The requested tool or resource is unavailable."): ToolAnswer => ({
  kind: "blocked",
  speak,
});

const isNotesAdapter = (value: DesktopToolsOptions["notes"]): value is NotesAdapter =>
  !!value && typeof (value as NotesAdapter).add === "function";

const hasCredentialLeak = (value: string, privateValues: readonly string[]) =>
  privateValues.some(
    (secret) => secret.length >= 4 && value.toLowerCase().includes(secret.toLowerCase()),
  ) ||
  /(?:[?&](?:token|key|password|secret|auth|session)=|(?:bearer|password|private key)\s+)/i.test(
    value,
  );

const connectorTool = (server: string, tool: string) => {
  try {
    return canonicalTool(server, tool);
  } catch {
    return undefined;
  }
};

const permissionProblem = (permission: McpPermission, schema: JsonObject | undefined) => {
  if (
    !(
      ["read", "write", "delete", "move", "copy", "rename", "undo", "send", "open"] as const
    ).includes(permission.effect as never) ||
    opaqueTool(permission.tool)
  )
    return "opaque";
  if (!schema || schemaShapeProblem(schema)) return "schema";
  const properties = objectOf(schema.properties)!;
  if (permission.fields.some((field) => fieldProblem(field.name, properties[field.name])))
    return "schema";
  if (
    Array.isArray(schema.required) &&
    schema.required.some(
      (key) => !permission.fields.some((field) => field.name === key && field.required),
    )
  )
    return "schema";
  return undefined;
};

const eventWords = (events: readonly { title: string; start: string }[], more: boolean) =>
  events.length
    ? `${events.length === 1 ? "One event" : `${events.length}${more ? " or more" : ""} events`}: ${events
        .slice(0, 8)
        .map(
          ({ title, start }) =>
            `${title || "Untitled"} on ${start.slice(0, 10)} at ${start.slice(11, 16)}`,
        )
        .join("; ")}.`
    : "No matching events.";

const when = (start: string) => `${start.slice(0, 10)} at ${start.slice(11, 16)}`;

const trialLabel = (action: PreparedCalendarAction) =>
  action.kind === "create"
    ? `add "${action.request.title}" on ${when(action.request.start)}`
    : `remove "${action.event.title}" on ${when(action.event.start)}, eventId ${action.event.eventId}`;

const boundLabel = (action: BoundAction) => {
  if (action.kind === "create")
    return `add "${action.request.title}" on ${when(action.request.start)}`;
  const { event, notify } = action;
  const guests = event.guests === 1 ? "its guest" : `all ${event.guests} guests`;
  const emails = {
    guests: ` with notify guests, which emails ${guests}`,
    external: " with notify external, which emails only guests outside Google Calendar",
    no_guests: "",
  }[notify];
  return `"${event.title}" on ${when(event.start)}, eventId ${event.id}${emails}`;
};

export const createToolHub = async (options: HubOptions) => {
  const protectedPaths = [
    ...(options.protectedPaths ?? []),
    ...(options.journalDir ? [options.journalDir] : []),
  ];
  const workspace = await createWorkspace(
    options.workspaceRoots,
    protectedPaths,
    options.folderBackend === undefined ? platformFolderBackend() : options.folderBackend,
  );
  const now = options.now ?? Date.now;
  const zone = options.timeZone ?? "Europe/Zurich";

  const journal: WorkspaceJournal | undefined = options.journalDir
    ? await openWorkspaceJournal({
        directory: options.journalDir,
        workspace,
        maxEntries: options.journalMaxEntries,
        maxBackupBytes: options.journalMaxBackupBytes,
        now,
      })
    : undefined;

  const registered = new Map<string, Registered>();
  let hubClosed = false;
  const connections: Awaited<ReturnType<typeof connectMcpServer>>[] = [];
  // Why a tool that Boopler knows can't be used.
  const unavailableReasons = new Map<
    string,
    { readonly speak: string; readonly outcome?: ConnectorOutcome }
  >();

  const register = (entry: Registered) => {
    if (registered.has(entry.definition.name)) throw new Error("Duplicate tool");
    registered.set(entry.definition.name, entry);
  };

  const tool = (
    name: string,
    effect: Effect,
    source: ToolSource,
    description: string,
    input: readonly Field[],
    run: Run,
    extra?: { readonly reversible?: boolean; readonly server?: string },
  ) =>
    register({ definition: toolDefinition(name, effect, source, description, input, extra), run });

  const unavailable = (names: readonly string[], speak: string) => {
    for (const name of names) unavailableReasons.set(name, { speak });
  };

  // 1. Local clock (supported on macOS and Linux)
  tool(
    "desktop_clock",
    "read",
    "desktop",
    "Tell the current local date, time, weekday and time zone",
    [
      {
        name: "timeZone",
        description: "An IANA time zone such as Asia/Tokyo; without it, the user's own",
      },
    ],
    async (args) => {
      const requestedZone = optStr(args, "timeZone") ?? zone;
      try {
        Intl.DateTimeFormat("en-GB", { timeZone: requestedZone }).format(0);
      } catch {
        throw toolRefusal("Unknown time zone.");
      }
      return readLocalClock(now(), requestedZone);
    },
  );

  // 2. Public web and weather, for a route whose AI has no web search of its own
  if (options.web) {
    const { search, fetchTransport } = options.web;
    if (search)
      tool("web_search", "read", "web", "Search the public web", fields("query"), (args, signal) =>
        search(str(args, "query"), signal).catch((error: unknown) => {
          throw toolRefusal(searchFailureWords(error));
        }),
      );
    tool(
      "web_fetch",
      "read",
      "web",
      "Read one public web page",
      fields("url"),
      async (args, signal) => {
        const page = await fetchPublicPage(
          publicUrl(str(args, "url")).href,
          signal,
          fetchTransport,
        );
        return { ...page, speak: pageSummary(page) };
      },
    );
    tool(
      "desktop_weather",
      "read",
      "desktop",
      `Tell the weather at a place now and until the day after tomorrow${search ? ". For a later day, such as the weekend, use web_search instead" : ""}`,
      [
        {
          name: "location",
          required: true,
          description: "The place and its country, such as Bern, Switzerland",
        },
      ],
      (args, signal) =>
        fetchScopedWeather({
          location: str(args, "location").trim(),
          signal,
          transport: fetchTransport,
          buildUrl: options.desktop?.weather?.buildUrl,
        }),
    );
  }

  // 3. Files in the chosen folder. With a journal they can be changed, and every change undone.
  const changes = ["write", "delete", "move", "copy", "rename", "undo"].map((it) => `file_${it}`);
  if (workspace.enabled) {
    const folder = {
      name: "path",
      description: "A folder inside the user's folder; without it, the whole of it",
    };
    const document = {
      name: "path",
      required: true,
      description: "The file's path, as file_list or file_search gives it",
    };
    tool(
      "file_list",
      "read",
      "local",
      "List the files in the user's folder",
      [folder],
      async (args) => {
        const entries = await workspace.list(optStr(args, "path"));
        return {
          path: optStr(args, "path") ?? ".",
          entries,
          speak: entries.length
            ? `Found ${entries.length} item${entries.length === 1 ? "" : "s"}: ${entries
                .slice(0, 8)
                .map((entry) => entry.path)
                .join(", ")}.`
            : "No eligible files found.",
        };
      },
    );
    tool(
      "file_search",
      "read",
      "local",
      "Search the user's folder by file name or by text inside the files",
      [{ name: "query", required: true, description: "A part of the name or of the text" }, folder],
      async (args) => {
        const query = str(args, "query");
        const matches = await workspace.search(query, optStr(args, "path"));
        return {
          query,
          matches,
          speak: matches.length
            ? `Found ${matches.length} match${matches.length === 1 ? "" : "es"}: ${matches
                .slice(0, 6)
                .map((item) => item.path)
                .join(", ")}.`
            : `No workspace files matched "${query}".`,
        };
      },
    );
    tool(
      "file_read",
      "read",
      "local",
      "Read a text file in the user's folder",
      [document],
      async (args, signal) =>
        workspace.run(
          "read",
          theOne(await workspace.find(str(args, "path"), false), workspace.label),
          signal,
        ),
    );

    if (journal) {
      const change = async (params: Parameters<WorkspaceJournal["runMutation"]>[0]) => {
        try {
          return (await journal.runMutation(params)).result;
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          if (/no safe capacity|unsettled journal entry/i.test(reason))
            throw toolRefusal(
              "Nothing was done: an earlier file change isn't settled yet. Restarting Boopler settles it.",
            );
          throw error;
        }
      };
      const undoable = { reversible: true };
      tool(
        "file_write",
        "write",
        "local",
        "Create a text file in the user's folder, or replace what's in it. It can be undone",
        [document, { name: "content", required: true, description: "The whole new text" }],
        async (args, signal, speaker) =>
          change({
            action: "write",
            turnId: speaker.turn,
            target: theOne(await workspace.find(str(args, "path"), true), workspace.label),
            content: str(args, "content"),
            signal,
          }),
        undoable,
      );
      tool(
        "file_delete",
        "delete",
        "local",
        "Delete a file in the user's folder. It can be undone",
        [document],
        async (args, signal, speaker) =>
          change({
            action: "delete",
            turnId: speaker.turn,
            target: theOne(await workspace.find(str(args, "path"), false), workspace.label),
            signal,
          }),
        undoable,
      );
      for (const action of ["move", "copy"] as const)
        tool(
          `file_${action}`,
          action,
          "local",
          `${action === "move" ? "Move" : "Copy"} a file inside the user's folder. It can be undone`,
          [
            document,
            {
              name: "destination",
              required: true,
              description: "The new path with the file name; nothing may be there yet",
            },
          ],
          async (args, signal, speaker) => {
            const target = theOne(await workspace.find(str(args, "path"), false), workspace.label);
            const destination = theOne(
              await workspace.find(str(args, "destination"), true),
              workspace.label,
            );
            if (destination.file)
              throw toolRefusal(
                `Nothing was done: ${workspace.label(destination)} already exists and isn't overwritten.`,
              );
            return change({ action, turnId: speaker.turn, target, destination, signal });
          },
          undoable,
        );
      tool(
        "file_rename",
        "rename",
        "local",
        "Rename a file and leave it where it is. It can be undone",
        [document, { name: "name", required: true, description: "The new file name" }],
        async (args, signal, speaker) => {
          const target = theOne(await workspace.find(str(args, "path"), false), workspace.label);
          const destination = await workspace
            .resolveRenameDestination(target, str(args, "name"))
            .catch((error: unknown) => {
              if (error instanceof Error && /already exists/i.test(error.message))
                throw toolRefusal(
                  `Nothing was done: ${str(args, "name")} already exists in that folder.`,
                );
              throw error;
            });
          return change({ action: "rename", turnId: speaker.turn, target, destination, signal });
        },
        undoable,
      );
      tool(
        "file_undo",
        "undo",
        "local",
        "Undo the last change Boopler made to a file, or the last one to a named file",
        [{ name: "target", description: "The file's path" }],
        async (args, signal) => {
          const snapshots = await journal
            .prepareUndo(optStr(args, "target"))
            .catch((error: unknown) => {
              const reason = error instanceof Error ? error.message : String(error);
              if (/stale undo target|collision/i.test(reason)) throw toolRefusal(reason);
              if (/unsettled entries/i.test(reason))
                throw toolRefusal(
                  "Nothing was done: an earlier file change isn't settled yet. Restarting Boopler settles it.",
                );
              throw error;
            });
          if (!snapshots.length) throw toolRefusal("There is no file change to undo.");
          const undone = await journal.executeUndo(
            theOne(snapshots, ({ label }) => label),
            signal,
          );
          return {
            ok: true,
            undone: undone.action,
            restored: undone.restored,
            entryId: undone.entryId,
            speak: `Undid ${undone.action} for ${undone.restored}.`,
          };
        },
      );
    } else unavailable(changes, "Boopler may only read this folder, so it can't change files.");
  }

  // 4. Notes
  const notesOption = options.desktop?.notes;
  const notes =
    notesOption === undefined || isNotesAdapter(notesOption)
      ? notesOption
      : createWorkspaceNotesAdapter({
          workspace,
          journal,
          root: notesOption.root,
          path: notesOption.path,
          now,
        });
  if (notes) {
    const list = { name: "list", description: "The list or section; without it, all or Notes" };
    tool("notes_list", "read", "desktop", "Name the user's note lists", [], async (_, signal) => {
      const listed = await notes.list(signal);
      return {
        ...listed,
        backend: notes.backend,
        speak: listed.lists.length
          ? `Note lists: ${listed.lists.join(", ")} (${listed.count} total).`
          : "No notes recorded yet.",
      };
    });
    tool("notes_read", "read", "desktop", "Read the user's notes", [list], async (args, signal) => {
      const read = await notes.read(optStr(args, "list"), signal);
      return {
        ...read,
        backend: notes.backend,
        speak: read.items.length
          ? `${read.list}: ${read.items.slice(0, 6).join("; ")}.`
          : `No items in ${read.list}.`,
      };
    });
    const areFiles = !isNotesAdapter(notesOption);
    if (!areFiles || journal)
      tool(
        "notes_add",
        "write",
        "desktop",
        "Add a note",
        [{ name: "text", required: true, description: "The note" }, list],
        async (args, signal, speaker) => {
          const added = await notes.add(
            {
              list: optStr(args, "list") ?? "Notes",
              text: str(args, "text"),
              turnId: speaker.turn,
            },
            signal,
          );
          return {
            ...added,
            backend: notes.backend,
            speak: `Added "${added.text}" to ${added.list}.`,
          };
        },
        { reversible: areFiles && !!journal },
      );
    else unavailable(["notes_add"], "Boopler may only read this folder, so it can't add notes.");
  } else
    unavailable(["notes_list", "notes_read", "notes_add"], "Notes aren't set up for this Boopler.");

  // 5. Reminders (EventKit on macOS / configured adapter; truthfully unsupported otherwise)
  const reminders = options.desktop?.reminders;
  if (reminders) {
    const list = { name: "list", description: "The reminder list; without it, the usual one" };
    tool(
      "reminders_list",
      "read",
      "desktop",
      "Read the user's reminders",
      [list],
      async (args, signal) => {
        const name = optStr(args, "list");
        if (
          name &&
          reminders.allowedLists?.length &&
          !reminders.allowedLists.some((allowed) => allowed.toLowerCase() === name.toLowerCase())
        )
          throw toolRefusal(
            `Boopler can't use the list "${name}", only ${reminders.allowedLists.join(", ")}.`,
          );
        const listed = await reminders.list(name, signal);
        return {
          ...listed,
          backend: reminders.backend,
          speak: listed.items.length
            ? `Reminders in ${listed.list}: ${listed.items
                .slice(0, 6)
                .map((item) => item.title)
                .join("; ")}.`
            : `No reminders in ${listed.list}.`,
        };
      },
    );
    tool(
      "reminders_add",
      "write",
      "desktop",
      "Add a reminder",
      [
        { name: "title", required: true, description: "What to remind the user of" },
        list,
        { name: "due", description: "Local date or date and time, YYYY-MM-DD or YYYY-MM-DDTHH:MM" },
      ],
      async (args, signal) => {
        const added = await reminders.add(
          validateReminderInput({
            title: str(args, "title"),
            list: optStr(args, "list") ?? reminders.allowedLists?.[0] ?? "Reminders",
            due: optStr(args, "due"),
            allowedLists: reminders.allowedLists,
          }),
          signal,
        );
        return {
          ...added,
          backend: reminders.backend,
          speak: `Added reminder "${added.title}" to ${added.list}.`,
        };
      },
    );
  } else
    unavailable(["reminders_list", "reminders_add"], "Reminders aren't set up for this Boopler.");

  // 6. Clipboard (bounded, read and write switched on separately)
  const clipboardConfig = options.desktop?.clipboard;
  const nativeClipboard =
    clipboardConfig && !clipboardConfig.adapter ? probeNativeClipboard() : undefined;
  const clipboardAdapter = clipboardConfig?.adapter ?? nativeClipboard?.adapter;
  const clipboardReadEnabled = Boolean(clipboardConfig?.allowRead && clipboardAdapter);
  const clipboardWriteEnabled = Boolean(clipboardConfig?.allowWrite && clipboardAdapter);
  const clipboardReason = clipboardConfig
    ? clipboardAdapter
      ? `Clipboard backend ready (${clipboardAdapter.backend}; read=${clipboardReadEnabled}, write=${clipboardWriteEnabled})`
      : (nativeClipboard?.reason ?? "No clipboard backend available")
    : "Clipboard integration not enabled";

  if (clipboardReadEnabled && clipboardAdapter)
    tool(
      "clipboard_read",
      "read",
      "desktop",
      "Read the text on the computer's clipboard",
      [],
      async (_, signal) => {
        const text = await clipboardAdapter.read(signal);
        return {
          text,
          bytes: Buffer.byteLength(text),
          backend: clipboardAdapter.backend,
          speak: text ? `Clipboard text: ${text.slice(0, 160)}` : "The clipboard is empty.",
        };
      },
    );
  else unavailable(["clipboard_read"], "Boopler can't read the clipboard on this computer.");

  if (clipboardWriteEnabled && clipboardAdapter)
    tool(
      "clipboard_write",
      "write",
      "desktop",
      "Put a text on the computer's clipboard",
      [{ name: "text", required: true, description: "The exact text" }],
      async (args, signal) => ({
        ...(await clipboardAdapter.write(validateClipboardText(str(args, "text")), signal)),
        backend: clipboardAdapter.backend,
        speak: "Copied text to the clipboard.",
      }),
    );
  else unavailable(["clipboard_write"], "Boopler can't write to the clipboard on this computer.");

  // 7. Opening pages and apps (only the listed apps, no shell)
  const openConfig = options.desktop?.open;
  const nativeOpen = openConfig && !openConfig.adapter ? probeNativeOpen() : undefined;
  const openAdapter = openConfig?.adapter ?? nativeOpen?.adapter;
  const allowedApps: readonly AllowedApp[] = (openConfig?.allowedApps ?? []).map(
    validateAllowedApp,
  );
  const allowedUrlHosts = openConfig?.allowedUrlHosts?.map((host) => host.toLowerCase());
  const openUrlEnabled = Boolean(openConfig?.allowUrls && openAdapter);
  const openAppEnabled = Boolean(allowedApps.length > 0 && openAdapter);
  const openReason = openConfig
    ? openAdapter
      ? `Opener ready (${openAdapter.backend})`
      : (nativeOpen?.reason ?? "No desktop opener available")
    : "App and URL opening not enabled";

  if (openUrlEnabled && openAdapter)
    tool(
      "desktop_open_url",
      "open",
      "desktop",
      "Open a public web page in the computer's browser",
      fields("url"),
      async (args, signal) => {
        const { href, hostname } = publicUrl(str(args, "url"));
        if (allowedUrlHosts?.length && !allowedUrlHosts.includes(hostname.toLowerCase()))
          throw toolRefusal(`Boopler may not open ${hostname}.`);
        return {
          ...(await openAdapter.openUrl(href, signal)),
          speak: `Opened ${hostname} in the browser.`,
        };
      },
    );
  else unavailable(["desktop_open_url"], "Boopler can't open web pages on this computer.");

  if (openAppEnabled && openAdapter)
    tool(
      "desktop_open_app",
      "open",
      "desktop",
      `Open an app on the computer: ${allowedApps.map(({ label }) => label).join(", ")}`,
      fields("app"),
      async (args, signal) => {
        const query = str(args, "app").trim().toLowerCase();
        const app = theOne(
          allowedApps.filter(
            (entry) =>
              entry.id.toLowerCase() === query ||
              entry.aliases?.some((alias) => alias.toLowerCase() === query) ||
              entry.label.toLowerCase().includes(query),
          ),
          ({ label }) => label,
        );
        return { ...(await openAdapter.openApp(app, signal)), speak: `Opened ${app.label}.` };
      },
    );
  else unavailable(["desktop_open_app"], "Boopler may not open apps on this computer.");

  // 8. Opt-in Scoped Shell (Linux Bubblewrap only; never unsandboxed)
  const scopedShell = await createScopedShell(workspace, options.desktop?.shell);
  if (scopedShell.available && workspace.enabled)
    tool(
      "shell_run",
      "shell",
      "desktop",
      `Run one command inside the user's folder (${scopedShell.mode}, in a sandbox)`,
      [
        {
          name: "command",
          required: true,
          description: "Single allowlisted command without shell operators",
        },
        { name: "root", description: "The folder's name, if there are several" },
      ],
      async (args, signal) => {
        const command = str(args, "command");
        try {
          scopedShell.parseCommand(command);
        } catch (error) {
          throw toolRefusal(error instanceof Error ? error.message : String(error));
        }
        const wanted = optStr(args, "root");
        const root = theOne(
          workspace.rootNames().filter((name) => wanted === undefined || name === wanted),
          (name) => name,
        );
        return scopedShell.run(root, command, signal);
      },
    );
  else unavailable(["shell_run"], scopedShell.reason);

  // 9. Google Calendar: the synthetic trial, or the user's own calendar
  const boundMode = options.calendar?.mode === "bound";
  const openedCalendar =
    options.calendar && !boundMode ? openCalendarTrial(options.calendar) : undefined;
  if (openedCalendar && !openedCalendar.ok) throw new Error(openedCalendar.code);
  const calendar = openedCalendar?.trial;
  const linkedAccount = options.calendar?.linkedAccount;
  const calendarSpeaker = (speaker: Speaker): Speaker =>
    linkedAccount ? { ...speaker, account: linkedAccount(speaker.account) ?? "" } : speaker;
  const range = [
    { name: "start", required: true, description: "Local time, YYYY-MM-DDTHH:MM" },
    { name: "end", required: true, description: "Local time, YYYY-MM-DDTHH:MM" },
    { name: "timeZone", required: true, description: "IANA time zone, such as Europe/Zurich" },
  ];
  if (calendar) {
    tool(
      "calendar_list",
      "read",
      "calendar",
      "List the events in the test calendar",
      range,
      async (args, signal, speaker) => {
        const listed = checkedCalendar(
          await calendar.list(calendarSpeaker(speaker), args as LocalRange, signal),
        );
        return { ...listed, speak: eventWords(listed.events, false) };
      },
    );
    tool(
      "calendar_create",
      "write",
      "calendar",
      "Add a labeled test event",
      [{ name: "title", required: true }, ...range],
      async (args, signal, speaker) => {
        const { action } = checkedCalendar(
          calendar.prepareCreate(calendarSpeaker(speaker), args as CreateRequest),
        );
        return checkedCalendar(await calendar.dispatch(calendarSpeaker(speaker), action, signal));
      },
    );
    tool(
      "calendar_delete",
      "delete",
      "calendar",
      "Remove a test event that Boopler added since it started",
      [{ name: "eventId" }, { name: "title" }],
      async (args, signal, speaker) => {
        const { actions } = checkedCalendar(
          calendar.prepareDelete(calendarSpeaker(speaker), args as DeleteRequest),
        );
        return checkedCalendar(
          await calendar.dispatch(calendarSpeaker(speaker), theOne(actions, trialLabel), signal),
        );
      },
    );
  }

  const openedBound =
    options.calendar && boundMode
      ? await openBoundCalendar({
          binding: options.calendar.binding,
          transport: options.calendar.transport,
          now,
          ...(options.calendar.pendingFile === undefined
            ? {}
            : { pendingFile: options.calendar.pendingFile }),
          ...(options.calendar.callTimeoutMs === undefined
            ? {}
            : { callTimeoutMs: options.calendar.callTimeoutMs }),
          ...(options.calendar.onDiagnostic ? { onDiagnostic: options.calendar.onDiagnostic } : {}),
        })
      : undefined;
  if (openedBound && !openedBound.ok) throw new Error(openedBound.code);
  const bound = openedBound?.calendar;
  if (bound) {
    type Found =
      | { readonly ok: false; readonly code: string }
      | {
          readonly ok: true;
          readonly events: readonly { readonly title: string; readonly start: string }[];
          readonly more?: boolean;
        };
    const events = (found: Found) => {
      if (!found.ok && found.code === "not-found")
        return { ok: true, events: [], speak: eventWords([], false) };
      const shown = checkedCalendar(found);
      return { ...shown, speak: eventWords(shown.events, shown.more === true) };
    };
    const which = [
      { name: "eventId", description: "From an earlier result, if several events fit" },
      { name: "title", description: "The event's title, or a part of it" },
      { name: "day", description: "The event's day, YYYY-MM-DD" },
    ];
    const notify = {
      name: "notify",
      description:
        "Who gets an email, if the event has guests: guests (all of them) or external (only those outside Google Calendar, whose copy is wrong otherwise). Leave it out unless the user said it",
    };
    tool(
      "calendar_list",
      "read",
      "calendar",
      "List the events in the user's calendar between two times",
      range,
      async (args, signal, speaker) =>
        events(await bound.list(calendarSpeaker(speaker), args as LocalRange, signal)),
    );
    tool(
      "calendar_search",
      "read",
      "calendar",
      "Find events in the user's calendar by words in their title, description or place",
      fields("query"),
      async (args, signal, speaker) =>
        events(await bound.search(calendarSpeaker(speaker), str(args, "query"), zone, signal)),
    );
    tool(
      "calendar_get",
      "read",
      "calendar",
      "Read one event in the user's calendar",
      which,
      async (args, signal, speaker) =>
        events(await bound.get(calendarSpeaker(speaker), args, zone, signal)),
    );
    tool(
      "calendar_create",
      "write",
      "calendar",
      "Add an event to the user's calendar, without guests",
      [{ name: "title", required: true }, ...range],
      async (args, signal, speaker) => {
        const { action } = checkedCalendar(
          await bound.prepareCreate(
            calendarSpeaker(speaker),
            args as { title: string } & LocalRange,
          ),
        );
        return checkedCalendar(await bound.dispatch(calendarSpeaker(speaker), action, signal));
      },
    );
    tool(
      "calendar_update",
      "write",
      "calendar",
      "Rename or move one event in the user's calendar. A moved event keeps its length",
      [
        ...which,
        { name: "newTitle" },
        { name: "newDay", description: "YYYY-MM-DD" },
        { name: "newTime", description: "HH:MM" },
        notify,
      ],
      async (args, signal, speaker) => {
        const { actions } = checkedCalendar(
          await bound.prepareUpdate(calendarSpeaker(speaker), args as UpdateRequest, zone, signal),
        );
        return checkedCalendar(
          await bound.dispatch(calendarSpeaker(speaker), theOne(actions, boundLabel), signal),
        );
      },
    );
    tool(
      "calendar_delete",
      "delete",
      "calendar",
      "Remove one event from the user's calendar. This can't be undone",
      [...which, notify],
      async (args, signal, speaker) => {
        const { actions } = checkedCalendar(
          await bound.prepareDelete(
            calendarSpeaker(speaker),
            args as BoundDeleteRequest,
            zone,
            signal,
          ),
        );
        return checkedCalendar(
          await bound.dispatch(calendarSpeaker(speaker), theOne(actions, boundLabel), signal),
        );
      },
    );
  }

  // 10. MCP connectors with host-reviewed effects and narrow string schemas
  const connectorSummaries: ConnectorSummary[] = [];
  // The workspace entry follows the latest live probe, not the status at start.
  const workspaceConnector = (): ConnectorSummary => {
    const status = workspace.status();
    return {
      id: "local:workspace",
      name: `Workspace (${workspace.rootNames().join(", ")})`,
      source: "local",
      connected: status.usable,
      detail: !status.usable
        ? `Unavailable: ${status.reason}`
        : journal
          ? "Reversible journal enabled"
          : "Read-only (no profile journal configured)",
    };
  };
  if (workspace.enabled) connectorSummaries.push(workspaceConnector());
  connectorSummaries.push({
    id: "desktop:integrations",
    name: "Desktop integrations",
    source: "desktop",
    connected: true,
    detail: `clock=yes, weather=${options.web ? "yes" : "no"}, notes=${notes ? "yes" : "no"}, reminders=${reminders ? "yes" : "no"}, shell=${scopedShell.available ? scopedShell.mode : "off"}`,
  });
  if (options.web) {
    connectorSummaries.push({
      id: "web:public",
      name: "Public web",
      source: "web",
      connected: true,
    });
  }
  if (calendar || bound) {
    connectorSummaries.push({
      id: "calendar:bound",
      name: bound ? "Bound Calendar" : "Bound Calendar (synthetic trial)",
      source: "calendar",
      connected: true,
    });
  }

  type Connection = Awaited<ReturnType<typeof connectMcpServer>>;
  type ConnectorState = {
    readonly config: McpConfig;
    readonly allowed: readonly McpPermission[];
    readonly mayConnect: () => Promise<boolean>;
    readonly account: string | undefined;
    readonly stillApproved: () => Promise<boolean>;
    connection: Connection | undefined;
    status: "connected" | "unavailable" | "detached";
    reason: string | undefined;
    tools: number;
    reconnecting: Promise<Connection | undefined> | undefined;
  };
  const connectorStates = new Map<string, ConnectorState>();
  type ConnectorWords = { readonly speak: string; readonly outcome: ConnectorOutcome };
  const reportOutcome = (outcome: ConnectorOutcome) => options.onConnectorOutcome?.(outcome);
  const connectorRefusal = ({ speak, outcome }: ConnectorWords) => {
    reportOutcome(outcome);
    return toolRefusal(speak);
  };
  const markUnavailable = (state: ConnectorState, words: ConnectorWords) => {
    for (const permission of state.allowed) {
      const name = connectorTool(state.config.name, permission.tool);
      if (!name) continue;
      registered.delete(name);
      unavailableReasons.set(name, words);
    }
  };
  const disconnectedWords = ({ config }: ConnectorState): ConnectorWords => ({
    outcome: "not-connected",
    speak: `The ${config.name} connector isn't connected. Reconnect it in the Boopler app.`,
  });
  const otherAccountWords = ({ config }: ConnectorState): ConnectorWords => ({
    outcome: "other-account",
    speak: `The ${config.name} connector isn't approved for the account Boopler uses now. Remove it and set it up again in the Boopler app.`,
  });
  const revokedWords = ({ config }: ConnectorState): ConnectorWords => ({
    outcome: "revoked",
    speak: `The ${config.name} connector was detached, removed or changed in the Boopler app, so I can't use it.`,
  });
  const signInRefusedWords = ({ config }: ConnectorState): ConnectorWords => ({
    outcome: "sign-in-refused",
    speak: `The ${config.name} connector's server refused its sign-in, which may have expired. Remove it and set it up again in the Boopler app.`,
  });
  const accessProblem = async (state: ConnectorState, account: string) => {
    if (state.account !== undefined && state.account !== account) return otherAccountWords(state);
    return (await state.stillApproved().catch(() => false)) ? undefined : revokedWords(state);
  };
  const changedWords = (state: ConnectorState): ConnectorWords => ({
    outcome: "changed",
    speak: `The ${state.config.name} connector changed this tool since you reviewed it. Review it again in the Boopler app.`,
  });
  const markChanged = (state: ConnectorState, name: string) => {
    if (registered.delete(name)) state.tools -= 1;
    state.reason = "some reviewed tools changed";
    unavailableReasons.set(name, changedWords(state));
  };
  const registerConnectorTool = (state: ConnectorState, permission: McpPermission) => {
    const { config } = state;
    const name = canonicalTool(config.name, permission.tool);
    const reviewed = state.connection!.tools.get(name);
    const properties = objectOf(reviewed?.properties)!;
    unavailableReasons.delete(name);
    registered.delete(name);
    tool(
      name,
      permission.effect,
      "mcp",
      permission.description,
      permission.fields,
      async (args, signal, { account }) => {
        const problem = await accessProblem(state, account);
        if (problem) throw connectorRefusal(problem);
        for (const [key, value] of Object.entries(args)) {
          const rule = objectOf(properties[key])!;
          const text = String(value);
          if (
            (Array.isArray(rule.enum) && !rule.enum.includes(value)) ||
            (typeof rule.minLength === "number" && text.length < rule.minLength) ||
            (typeof rule.maxLength === "number" && text.length > rule.maxLength)
          )
            throw new Error("MCP argument violates discovered schema");
          if (
            key !== "text" &&
            key !== "content" &&
            /(?:^[/\\]|\.\.[/\\]|(?:^|[/\\])\.(?:env|ssh|git|config)|\b(?:sudo|credentials?|passwords?|private[-_]?key|devices\.(?:json(?:\.\S+)?|lock)|journal\.(?:json(?:\.\S+)?|lock)|control\.sock|companion\.(?:crt|key|csr)|ca\.(?:crt|key)|chatgpt-(?:host|client|auth)\.(?:json(?:\.\S+)?|lock))\b)/i.test(
              text,
            )
          )
            throw new Error("Protected MCP argument");
        }
        if (!permission.authorize(args)) throw new Error("MCP resource denied");
        const connection = await liveConnection(state);
        if (!connection || !registered.has(name)) {
          const { speak, outcome } = unavailableReasons.get(name) ?? disconnectedWords(state);
          throw connectorRefusal({ speak, outcome: outcome ?? "not-connected" });
        }
        // Reconnecting takes time, so the approval is read once more here.
        const withdrawn = await accessProblem(state, account);
        if (withdrawn) throw connectorRefusal(withdrawn);
        try {
          const output = await connection.call(name, args, signal, permission.contract);
          reportOutcome(failedResult(output) ? "tool-error" : "done");
          return output;
        } catch (error) {
          if (error instanceof McpToolChanged) {
            markChanged(state, name);
            throw connectorRefusal(changedWords(state));
          }
          if (error instanceof McpSignInRefused) {
            await refuseSignIn(state);
            throw connectorRefusal(signInRefusedWords(state));
          }
          reportOutcome(signal.aborted ? "cancelled" : "failed");
          throw error;
        }
      },
      { server: config.name },
    );
  };
  // Connects and checks each reviewed tool against what the server offers now.
  // A tool the server dropped or changed stays unavailable until it's reviewed again.
  const disconnect = (state: ConnectorState, reason: string, words: ConnectorWords) => {
    state.connection = undefined;
    state.status = "unavailable";
    state.reason = reason;
    state.tools = 0;
    markUnavailable(state, words);
    return undefined;
  };
  let servedAccount = options.account;
  const serves = ({ account }: ConnectorState) =>
    account === undefined || account === servedAccount;
  const attach = async (state: ConnectorState) => {
    let connection: Connection;
    if (!serves(state))
      return disconnect(
        state,
        servedAccount === undefined ? "account not verified" : "approved for another account",
        otherAccountWords(state),
      );
    if (!(await state.stillApproved().catch(() => false)))
      return disconnect(state, "no longer approved", revokedWords(state));
    if (!(await state.mayConnect().catch(() => false)))
      return disconnect(state, "needs a new approval", {
        outcome: "not-approved",
        speak: `The ${state.config.name} connector needs your approval again. Set it up again in the Boopler app.`,
      });
    // The account may have changed while the approval was read.
    if (!serves(state)) return undefined;
    try {
      connection = await connectMcpServer(state.config);
    } catch (error) {
      return error instanceof McpSignInRefused
        ? disconnect(state, "sign-in refused", signInRefusedWords(state))
        : disconnect(state, "connection failed", disconnectedWords(state));
    }
    if (hubClosed || state.status === "detached" || !serves(state)) {
      await connection.close();
      return undefined;
    }
    state.connection = connection;
    connections.push(connection);
    state.status = "connected";
    state.reason = undefined;
    let usable = 0;
    for (const permission of state.allowed) {
      const name = connectorTool(state.config.name, permission.tool);
      if (!name) continue;
      const offered = connection.catalog.find((entry) => entry.name === permission.tool);
      if (
        permissionProblem(permission, connection.tools.get(name)) ||
        (permission.contract !== undefined && offered?.contract !== permission.contract)
      ) {
        registered.delete(name);
        unavailableReasons.set(name, changedWords(state));
        continue;
      }
      registerConnectorTool(state, permission);
      usable += 1;
    }
    state.tools = usable;
    if (usable < state.allowed.length) state.reason = "some reviewed tools changed";
    return connection;
  };
  const retire = async (state: ConnectorState) => {
    const connection = state.connection;
    state.connection = undefined;
    if (!connection) return;
    const index = connections.indexOf(connection);
    if (index >= 0) connections.splice(index, 1);
    await connection.close().catch(() => undefined);
  };
  // A running companion doesn't try a refused sign-in again.
  const refuseSignIn = async (state: ConnectorState) => {
    await retire(state);
    disconnect(state, "sign-in refused", signInRefusedWords(state));
  };
  // A stdio server that exited is started again once, with the same review.
  const liveConnection = async (state: ConnectorState) => {
    if (state.status === "detached" || hubClosed) return undefined;
    if (state.connection?.alive()) return state.connection;
    state.reconnecting ??= (async () => {
      await retire(state);
      return attach(state);
    })().finally(() => {
      state.reconnecting = undefined;
    });
    return state.reconnecting;
  };

  let accountChange: Promise<unknown> = Promise.resolve();
  const useAccount = (account: string | undefined) => {
    if (hubClosed || account === servedAccount) return accountChange;
    servedAccount = account;
    accountChange = accountChange
      .catch(() => undefined)
      .then(() =>
        Promise.all(
          [...connectorStates.values()]
            .filter((state) => state.account !== undefined && state.status !== "detached")
            .map(async (state) => {
              await state.reconnecting?.catch(() => undefined);
              await retire(state);
              await attach(state);
            }),
        ),
      );
    return accountChange;
  };

  try {
    for (const { config, allowed, mayConnect, account, stillApproved } of options.connectors) {
      canonicalTool(config.name, "test");
      if (connectorStates.has(config.name)) throw new Error("Duplicate MCP connector");
      const state: ConnectorState = {
        config,
        allowed,
        mayConnect: mayConnect ?? (async () => true),
        account,
        stillApproved: stillApproved ?? (async () => true),
        connection: undefined,
        status: "unavailable",
        reason: undefined,
        tools: 0,
        reconnecting: undefined,
      };
      connectorStates.set(config.name, state);
      await attach(state);
    }
  } catch (error) {
    await Promise.allSettled(connections.map((connection) => connection.close()));
    throw error;
  }

  const connectorSummary = (state: ConnectorState): ConnectorSummary => ({
    id: `mcp:${state.config.name}`,
    name: state.config.name,
    source: "mcp",
    connected: state.status === "connected",
    detail:
      state.status === "detached"
        ? "detached"
        : state.status === "unavailable"
          ? (state.reason ?? "unavailable")
          : `${state.tools} of ${state.allowed.length} reviewed tools available${state.reason ? `; ${state.reason}` : ""}`,
  });

  const availability = (): readonly DesktopIntegrationStatus[] =>
    desktopPlatformInventory({
      workspaceEnabled: workspace.enabled,
      workspaceStatus: workspace.status(),
      journalEnabled: !!journal,
      webEnabled: !!options.web,
      notesConfigured: !!notes,
      notesBackend: notes?.backend,
      remindersConfigured: !!reminders,
      remindersBackend: reminders?.backend,
      clipboardReadEnabled,
      clipboardWriteEnabled,
      clipboardReason,
      openUrlEnabled,
      openAppCount: allowedApps.length,
      openReason,
      shellAvailable: scopedShell.available,
      shellReason: scopedShell.reason,
    });

  const conversations = new Set<() => void>();

  const openConversation = (binding: ConversationIdentity) => {
    if (hubClosed) throw new Error("Tool hub closed");
    const identity = Object.freeze({ ...binding });
    if (
      !identity.deviceId ||
      !identity.conversationId ||
      !identity.account ||
      !["official", "private"].includes(identity.route) ||
      identity.currentAccount() !== identity.account
    )
      throw new Error("Missing authenticated conversation binding");
    let turn = 0;
    let closed = false;
    let changing: Promise<unknown> = Promise.resolve();
    // A provider asked for its own yes before it carries out this call.
    let asked: { readonly call: string; readonly challenge: CalendarChallenge } | undefined;
    const close = () => {
      closed = true;
      asked?.challenge.cancel();
      asked = undefined;
      conversations.delete(close);
    };
    conversations.add(close);
    const isValid = (signal: AbortSignal) =>
      !closed && !signal.aborted && identity.currentAccount() === identity.account;

    const carryOut = async ({ name, args }: ToolCall, signal: AbortSignal) => {
      const entry = registered.get(name);
      if (!entry) {
        const known = unavailableReasons.get(name);
        if (known?.outcome) reportOutcome(known.outcome);
        throw toolRefusal(known?.speak ?? "Boopler has no such tool.");
      }
      const checked = checkedArgs(entry.definition.parameters, args);
      if (["web_search", "web_fetch", "desktop_weather", "desktop_open_url"].includes(name)) {
        const value = String(Object.values(checked)[0]);
        const isAddress = name === "web_fetch" || name === "desktop_open_url";
        const hidden = [identity.account, ...(options.web?.privateValues?.() ?? [])];
        if (hasCredentialLeak(isAddress ? decodeURIComponent(value) : value, hidden))
          throw toolRefusal("Boopler doesn't send account or sign-in data to the web.");
      }
      if (name.startsWith("file_") && workspace.enabled) {
        const status = await workspace.refreshStatus();
        if (!status.usable)
          throw toolRefusal(`The user's folder can't be used right now: ${status.reason}.`);
      }
      if (!isValid(signal)) return blocked("The request ended before this ran.");
      turn += 1;
      const speaker = { device: identity.deviceId, account: identity.account, turn };
      const call = JSON.stringify([name, Object.entries(checked).toSorted()]);
      const answered = asked?.call === call ? asked.challenge : undefined;
      if (!answered) asked?.challenge.cancel();
      asked = undefined;
      const output = answered
        ? await answered.respond("yes", signal)
        : await entry.run(checked, signal, speaker);
      if (!providerChallenge(output)) return answerOf(output);
      if (!isValid(signal)) {
        output.cancel();
        return blocked("The request ended before this ran.");
      }
      asked = { call, challenge: output };
      return {
        ...blocked(
          `Nothing changed yet. ${output.speak} If the user says yes, call this again with the same values.`,
        ),
        wantsYes: true,
      };
    };

    return {
      // Runs what the AI chose, as it is. The AI decides by itself when to use a tool and when to ask
      // first; Boopler only says what came of it.
      call: async (call: ToolCall, signal: AbortSignal): Promise<ToolAnswer> => {
        const run = () =>
          carryOut(call, signal).catch((error: unknown) =>
            blocked(isToolRefusal(error) ? error.message : "The action could not be completed."),
          );
        if (registered.get(call.name)?.definition.effect === "read") return run();
        // Two changes may be about the same thing, so they wait for each other.
        const mine = changing.then(run);
        changing = mine;
        return mine;
      },
      close,
    };
  };

  return {
    calendarStatus: () => calendar?.status(),
    boundCalendarStatus: () => bound?.status(),
    calendarOperator: () => calendar?.status().operator ?? bound?.status().operator,
    reconcileCalendar: () => calendar?.reconcile() ?? bound?.reconcile(),
    journalStatus: (): JournalStatusSummary | undefined => journal?.status(),
    // An unusable folder can't show what an interrupted change did, so its
    // entries stay as they are until a start where the folder opens again.
    reconcileWorkspace: (signal?: AbortSignal): Promise<ReconcileReport> | undefined =>
      journal &&
      workspace.refreshStatus().then((status) =>
        status.usable
          ? journal.reconcile(signal)
          : {
              checked: 0,
              applied: 0,
              unchanged: 0,
              undone: 0,
              reverted: 0,
              uncertain: 0,
              outcomes: [],
            },
      ),
    desktopAvailability: availability,
    workspaceStatus: () => workspace.status(),
    // Names the verified account, or undefined once there's none. Connects its
    // connectors, closes every other account's, and settles when both are done.
    useAccount: async (account: string | undefined) => {
      await useAccount(account);
    },
    // Whether a call by this name gets a real answer, if only why it can't run.
    knowsTool: (name: string) => registered.has(name) || unavailableReasons.has(name),
    // For a conversation's account, without the tools another account approved. What somebody has connected can also
    // depend on the Boopler, see `connections/hub.ts`.
    definitions: (account?: string, _boopler?: string): readonly ToolDefinition[] =>
      [...registered.values()].flatMap(({ definition }) => {
        const owner = definition.server && connectorStates.get(definition.server)?.account;
        return account !== undefined && owner !== undefined && owner !== account
          ? []
          : [structuredClone(definition)];
      }),
    summaries: (): readonly ToolSummary[] =>
      [...registered.values()].map(({ definition }) => ({
        name: definition.name,
        description: definition.description,
        effect: definition.effect,
        source: definition.source,
        risk: definition.risk,
        ...(definition.reversible ? { reversible: true } : {}),
        ...(definition.server ? { server: definition.server } : {}),
      })),
    connectors: (): readonly ConnectorSummary[] => [
      ...connectorSummaries.map((entry) =>
        entry.id === "local:workspace" ? workspaceConnector() : { ...entry },
      ),
      ...[...connectorStates.values()].map(connectorSummary),
    ],
    reconnectConnector: async (name: string) => {
      const state = connectorStates.get(name);
      if (!state || hubClosed) return undefined;
      state.status = "unavailable";
      await state.reconnecting?.catch(() => undefined);
      await retire(state);
      await attach(state);
      return connectorSummary(state);
    },
    detachConnector: async (name: string) => {
      const state = connectorStates.get(name);
      if (!state) return undefined;
      state.status = "detached";
      state.reason = undefined;
      state.tools = 0;
      markUnavailable(state, {
        outcome: "revoked",
        speak: `The ${name} connector is detached. Attach it again in the Boopler app.`,
      });
      await retire(state);
      return connectorSummary(state);
    },
    openConversation,
    close: async () => {
      if (hubClosed) return;
      hubClosed = true;
      for (const close of conversations) close();
      await Promise.all(connections.map((connection) => connection.close()));
    },
  };
};

export type ToolHub = Awaited<ReturnType<typeof createToolHub>>;
