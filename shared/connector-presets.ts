// The connections people commonly ask for, with what this build supports for
// each. A preset is only a description: it starts nothing and holds no
// credential. Endpoints and sign-in methods were checked on 2026-12-18 with an
// unauthenticated MCP request to each published address: Google's servers
// answered tools/list, the others asked for their own OAuth sign-in (401 with
// OAuth protected-resource metadata).

export type PresetState = "available" | "desktop_only" | "needs_provider_setup";

export type PresetReason =
  | "google_scopes_not_granted"
  | "provider_oauth_unsupported"
  | "provider_app_registration"
  | "macos_only";

export type ConnectorPreset = {
  readonly id: string;
  readonly label: string;
  readonly kind: "builtin" | "mcp" | "desktop" | "custom";
  readonly endpoint?: string;
  readonly auth: "google" | "provider_oauth" | "none" | "entered_values";
  readonly state: PresetState;
  readonly reason?: PresetReason;
  readonly summary: string;
  readonly reference: string;
};

export const connectorPresets: readonly ConnectorPreset[] = Object.freeze([
  {
    id: "google_calendar",
    label: "Google Calendar",
    kind: "builtin",
    endpoint: "https://calendarmcp.googleapis.com/mcp/v1",
    auth: "google",
    state: "available",
    summary:
      "Boopler's own Calendar tools on one calendar you bind, through Google's sign-in. Link it under Tools.",
    reference: "https://calendarmcp.googleapis.com/mcp/v1",
  },
  {
    id: "gmail",
    label: "Gmail",
    kind: "mcp",
    endpoint: "https://gmailmcp.googleapis.com/mcp/v1",
    auth: "google",
    state: "needs_provider_setup",
    reason: "google_scopes_not_granted",
    summary:
      "Google publishes a Gmail MCP server. Boopler's Google sign-in asks only for Calendar access, so Gmail stays off until a Gmail sign-in is set up and approved.",
    reference: "https://gmailmcp.googleapis.com/mcp/v1",
  },
  {
    id: "google_drive",
    label: "Google Drive",
    kind: "mcp",
    endpoint: "https://drivemcp.googleapis.com/mcp/v1",
    auth: "google",
    state: "needs_provider_setup",
    reason: "google_scopes_not_granted",
    summary:
      "Google publishes a Drive MCP server. It needs a Google sign-in with Drive access, which Boopler doesn't ask for yet.",
    reference: "https://drivemcp.googleapis.com/mcp/v1",
  },
  {
    id: "google_docs",
    label: "Google Docs",
    kind: "mcp",
    endpoint: "https://docsmcp.googleapis.com/mcp/v1",
    auth: "google",
    state: "needs_provider_setup",
    reason: "google_scopes_not_granted",
    summary:
      "Google publishes a Docs MCP server. It needs a Google sign-in with Docs access, which Boopler doesn't ask for yet.",
    reference: "https://docsmcp.googleapis.com/mcp/v1",
  },
  {
    id: "slack",
    label: "Slack",
    kind: "mcp",
    endpoint: "https://mcp.slack.com/mcp",
    auth: "provider_oauth",
    state: "needs_provider_setup",
    reason: "provider_app_registration",
    summary:
      "Slack's MCP server signs in with OAuth for a registered Slack app. Boopler has no such app and doesn't copy tokens from other apps.",
    reference: "https://mcp.slack.com/mcp",
  },
  {
    id: "notion",
    label: "Notion",
    kind: "mcp",
    endpoint: "https://mcp.notion.com/mcp",
    auth: "provider_oauth",
    state: "needs_provider_setup",
    reason: "provider_oauth_unsupported",
    summary:
      "Notion's MCP server signs in with MCP OAuth. Boopler's connectors don't support that sign-in yet, and Boopler doesn't copy tokens from other apps.",
    reference: "https://mcp.notion.com/mcp",
  },
  {
    id: "todoist",
    label: "Todoist",
    kind: "mcp",
    endpoint: "https://ai.todoist.net/mcp",
    auth: "provider_oauth",
    state: "needs_provider_setup",
    reason: "provider_oauth_unsupported",
    summary:
      "Todoist's MCP server signs in with MCP OAuth. Boopler's connectors don't support that sign-in yet.",
    reference: "https://ai.todoist.net/mcp",
  },
  {
    id: "apple_reminders",
    label: "Reminders",
    kind: "desktop",
    auth: "none",
    state: "desktop_only",
    reason: "macos_only",
    summary:
      "Apple Reminders through Boopler's desktop tools, on macOS only, for the lists you allow. Elsewhere, add a reminders server as a custom MCP.",
    reference: "shared/desktop-tools.ts",
  },
  {
    id: "custom",
    label: "Custom MCP server",
    kind: "custom",
    auth: "entered_values",
    state: "available",
    summary:
      "A local program (stdio) or an HTTPS address (Streamable HTTP). Values such as an API key are typed into Boopler and kept in its profile, never copied from another app.",
    reference: "https://modelcontextprotocol.io/specification/2025-03-26/basic/transports",
  },
]);
