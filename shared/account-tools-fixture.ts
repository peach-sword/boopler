import assert from "node:assert/strict";

import {
  describeDraft,
  enableDraft,
  inspectDraft,
  setAttached,
  type ConnectorDraft,
  type ToolChoice,
} from "./connector-admin.ts";
import { serveConnectorFixture } from "./connector-fixture.ts";

// Two made-up notes apps for the offline checks of both editions: "mine",
// approved for the account that speaks, and "theirs", approved for another.
// They go through the same setup a person uses; nothing leaves 127.0.0.1.

const choices: readonly Omit<ToolChoice, "contract">[] = [
  {
    tool: "list_notes",
    effect: "read",
    fields: [{ name: "query" }],
  },
  {
    tool: "create_draft",
    effect: "write",
    fields: [{ name: "text" }, { name: "channel", values: ["team"] }],
  },
  { tool: "send_draft", effect: "send", fields: [{ name: "title" }] },
];

export const openAccountTools = async (dir: string, account: string) => {
  const servers = { mine: serveConnectorFixture(), theirs: serveConnectorFixture() };
  const approve = async (name: keyof typeof servers, owner: string) => {
    const options = { dir, account: owner };
    const draft: ConnectorDraft = {
      kind: "custom",
      name,
      transport: "http",
      url: servers[name].url,
    };
    assert.ok((await describeDraft(draft, options)).ok);
    const inspected = await inspectDraft(draft, {}, options);
    assert.ok(inspected.ok);
    const enabled = await enableDraft(
      draft,
      {},
      choices.map((choice) => ({
        ...choice,
        contract: inspected.inspection.tools.find(({ tool }) => tool === choice.tool)!.contract,
      })),
      options,
    );
    assert.ok(enabled.ok);
  };
  await approve("mine", account);
  await approve("theirs", "another-account");
  const setup = {
    mine: servers.mine.requests().length,
    theirs: servers.theirs.requests().length,
  };
  return {
    ...servers,
    // Requests since the setup, so 0 means Boopler never reached the server.
    reached: (name: keyof typeof servers) => servers[name].requests().length - setup[name],
    setAttached: async (name: keyof typeof servers, attached: boolean) =>
      assert.ok((await setAttached({ dir }, name, attached)).ok),
    stop: () => {
      servers.mine.stop();
      servers.theirs.stop();
    },
  };
};

// Every ordinary log line of conversations that asked only for account tools:
// what a request was about and whose it was must be in none of them.
export const connectorLogOutcomes = (
  logs: readonly Readonly<Record<string, unknown>>[],
  route: "official" | "private",
  privateIds: readonly string[],
) => {
  const text = JSON.stringify(logs);
  assert.ok(
    !/mcp__|\bmine\b|\btheirs\b|list_notes|(?:create|send|delete)_draft|Lunch|trip/i.test(text),
    "a connector, tool or request reached the logs",
  );
  for (const id of [...privateIds, "another-account"])
    assert.ok(!text.includes(id), "an account reached the logs");
  assert.ok(!logs.some(({ event }) => /^(?:codex-)?tool-(?:call|denied)$/.test(String(event))));
  const lines = logs.filter(({ event }) => String(event).startsWith("connector-"));
  for (const line of lines) {
    assert.equal(Object.keys(line).join(), "event,route,outcome");
    assert.equal(line.route, route);
  }
  const of = (name: string) =>
    lines.filter(({ event }) => event === name).map(({ outcome }) => String(outcome));
  return { gate: of("connector-tool"), requests: of("connector-request") };
};

export const accountToolNames = (names: readonly string[]) =>
  names.filter((name) => name.startsWith("mcp__")).toSorted();

export const approvedToolNames = [
  "mcp__mine__create_draft",
  "mcp__mine__list_notes",
  "mcp__mine__send_draft",
];
