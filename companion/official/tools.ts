import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  authorizeGoogle,
  googleEndpoints,
  openGoogleSession,
  readGoogleLink,
  readOAuthClient,
  removeGoogleLink,
  saveGoogleLink,
  type GoogleEndpoints,
} from "../../shared/google-account.ts";
import { connectorsFileName, readConnectors } from "../../shared/connector-store.ts";
import { isConnectorTool } from "../../shared/mcp-client.ts";
import { createCalendarRecheck } from "../../shared/calendar-recheck.ts";
import { checkOwnCalendar, createGoogleCalendarTransport } from "../../shared/google-calendar.ts";
import type { PublicFetchTransport } from "../../shared/public-web.ts";
import {
  createToolHub,
  type HubOptions,
  type PublicWeb,
  type ToolHub,
} from "../../shared/tool-hub.ts";

type Log = (event: string, fields: Record<string, unknown>) => void;
type Print = (line: string) => void;

export const officialToolFiles = (profileDir: string) => ({
  googleLink: join(profileDir, "google-calendar.json"),
  journal: join(profileDir, "workspace-journal"),
  connectors: join(profileDir, connectorsFileName),
  calendarPending: join(profileDir, "calendar-pending.json"),
});

export type OfficialToolsOptions = {
  readonly profileDir: string;
  readonly account: string;
  readonly calendarDevice?: string | undefined;
  readonly calendarMode?: "trial" | "bound";
  readonly workspaceDir?: string | undefined;
  readonly workspaceChanges?: boolean;
  readonly search?: PublicWeb["search"];
  // An AI that can't search the web can still read a page and tell the weather.
  readonly readsWeb?: boolean;
  readonly privateValues?: () => readonly string[];
  readonly log: Log;
  readonly endpoints?: GoogleEndpoints;
  readonly fetchTransport?: PublicFetchTransport;
  readonly recheckDelaysMs?: readonly number[];
  readonly calendarTimeoutMs?: number;
  readonly now?: () => number;
};

// The official route's tool host: public web search and fetch, the linked
// Google Calendar, and an optional workspace. The workspace is read-only
// unless the owner allowed changes: only then does the hub get its journal and
// with it the write, copy, move and delete tools.
export const openOfficialTools = async (options: OfficialToolsOptions) => {
  const files = officialToolFiles(options.profileDir);
  const { endpoints = googleEndpoints, log } = options;
  const google = await openGoogleSession(files.googleLink, { endpoints });
  if (google && google.link.conversationAccount !== options.account)
    log("calendar", { step: "link-account-mismatch" });
  let opened: ToolHub | undefined;
  const recheck = createCalendarRecheck(() => opened, log, options.recheckDelaysMs);
  const calendar: HubOptions["calendar"] =
    google && options.calendarDevice
      ? {
          mode: options.calendarMode ?? "trial",
          pendingFile: files.calendarPending,
          trial: `butler-${new Date().toISOString().slice(0, 19)}`,
          binding: {
            account: google.link.email,
            calendarId: google.link.calendarId,
            device: options.calendarDevice,
          },
          transport: createGoogleCalendarTransport(google, endpoints),
          linkedAccount: (account) =>
            account === google.link.conversationAccount ? google.account() : undefined,
          ...(options.calendarTimeoutMs === undefined
            ? {}
            : { callTimeoutMs: options.calendarTimeoutMs }),
          onDiagnostic: ({ event: step, ...fields }) => {
            log("calendar", { step, ...fields });
            setTimeout(recheck.start, 0);
          },
        }
      : undefined;
  const hub: ToolHub = await createToolHub({
    workspaceRoots: options.workspaceDir
      ? [{ name: "workspace", directory: resolve(options.workspaceDir) }]
      : [],
    protectedPaths: [resolve(options.profileDir)],
    ...(options.workspaceDir && options.workspaceChanges ? { journalDir: files.journal } : {}),
    connectors: await readConnectors(files.connectors),
    account: options.account,
    onConnectorOutcome: (outcome) => log("connector-tool", { route: "official", outcome }),
    ...(calendar ? { calendar } : {}),
    ...(options.search || options.readsWeb
      ? {
          web: {
            search: options.search,
            privateValues: () => [
              ...(options.privateValues?.() ?? []),
              ...(google ? [google.link.email, google.link.calendarId] : []),
            ],
            ...(options.fetchTransport ? { fetchTransport: options.fetchTransport } : {}),
          },
        }
      : {}),
    ...(options.now ? { now: options.now } : {}),
  });
  opened = hub;
  await hub.reconcileWorkspace();
  recheck.start();
  return {
    hub,
    close: async () => {
      recheck.stop();
      await hub.close();
    },
    facts: {
      // These facts are logged, so they name no connector and no tool of one.
      tools: hub
        .definitions()
        .map(({ name }) => name)
        .filter((name) => !isConnectorTool(name)),
      calendar: calendar
        ? `linked, ${calendar.mode === "bound" ? "bound calendar" : "synthetic trial"}`
        : google
          ? "linked, no --calendar-device"
          : "not linked",
      connectors: hub
        .connectors()
        .filter(({ source }) => source === "mcp")
        .map(({ connected }) => (connected ? "connected" : "unavailable")),
      workspace: (() => {
        if (!options.workspaceDir) return "none";
        const status = hub.workspaceStatus();
        if (!status.usable) return `unavailable: ${status.reason}`;
        return options.workspaceChanges ? "read and change" : "read only";
      })(),
    },
  };
};

const required = (value: string | undefined, name: string) => {
  if (!value) throw new Error(`--${name} is required`);
  return value;
};

export const googleSignIn = async (
  options: {
    readonly profileDir: string;
    readonly clientFile: string | undefined;
    readonly calendarId: string | undefined;
    readonly account: string;
  },
  print: Print,
) => {
  const path = officialToolFiles(options.profileDir).googleLink;
  const calendarId = required(options.calendarId, "calendar-id");
  if (existsSync(path))
    throw new Error("a Google Calendar is already linked; run google sign-out first");
  const client = await readOAuthClient(required(options.clientFile, "client-file"));
  const grant = await authorizeGoogle({
    client,
    open: (url) => {
      print("Open this address in your browser and allow Boopler to see and edit your events:");
      print(url);
    },
  });
  await checkOwnCalendar(grant.accessToken, calendarId, googleEndpoints);
  await saveGoogleLink(path, {
    version: 1,
    clientId: grant.clientId,
    clientSecret: grant.clientSecret,
    email: grant.email,
    refreshToken: grant.refreshToken,
    calendarId,
    conversationAccount: options.account,
    savedAt: new Date().toISOString(),
  });
  print(`Linked ${grant.email}'s own calendar to this profile's OpenAI key. Saved with mode 600.`);
  print("Restart the companion with --calendar-device <id> to use it from that button.");
};

export const googleStatus = async (profileDir: string, print: Print) => {
  const link = await readGoogleLink(officialToolFiles(profileDir).googleLink);
  if (!link) return print("No Google Calendar is linked.");
  print(JSON.stringify({ linkedAs: link.email, calendar: link.calendarId, savedAt: link.savedAt }));
};

export const googleSignOut = async (profileDir: string, print: Print) => {
  const outcome = await removeGoogleLink(officialToolFiles(profileDir).googleLink);
  if (outcome === "not-linked") return print("No Google Calendar is linked.");
  print(
    "This profile's Google Calendar link is deleted. A running companion can't use it any more.",
  );
  print(
    outcome === "revoked"
      ? "Google revoked the access."
      : "Google didn't confirm the revocation. Remove Boopler under Third-party connections in your Google Account. An older link may be listed there as Buttler or Butler.",
  );
};
