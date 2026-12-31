import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { makeCheckIdentity } from "./check-identity.ts";
import { connectMcpServer, objectOf, type McpConfig } from "./mcp-client.ts";
import { createMcpFixture } from "./tool-mcp-fixture.ts";

type Check = (name: string, run: () => Promise<void>) => Promise<void>;
type Certificate = { readonly cert: string; readonly key: string };

const secret = "dummy-credential";
const headers = { authorization: `Bearer ${secret}` };
const httpConfig = (url: string, configured?: Record<string, string>): McpConfig => ({
  name: "remote",
  transport: "http",
  url,
  headers: configured,
});

const issueCertificate = async (directory: string, address: string): Promise<Certificate> => {
  await makeCheckIdentity(directory, undefined, [address]);
  return {
    cert: await Bun.file(join(directory, "companion.crt")).text(),
    key: await Bun.file(join(directory, "companion.key")).text(),
  };
};

const sessionSteps = [
  "initialize",
  "notifications/initialized",
  "tools/list",
  "tools/call",
  "DELETE",
];

const startFixture = (tls?: Certificate, redirectTo?: string) => {
  const mcp = createMcpFixture();
  const requests: { readonly step: string; readonly authorization: string | null }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    tls,
    fetch: async (req) => {
      const message = req.method === "POST" ? objectOf(await req.json()) : undefined;
      const step = String(message?.method ?? req.method);
      const authorization = req.headers.get("authorization");
      requests.push({ step, authorization });
      if (redirectTo && new URL(req.url).searchParams.get("redirect") === step)
        return Response.redirect(redirectTo, 307);
      if (tls && authorization !== headers.authorization)
        return new Response(null, { status: 401 });
      const reply = message && (await mcp.handle(message));
      return reply
        ? Response.json(reply, { headers: { "mcp-session-id": "fixture-session" } })
        : new Response(null, { status: 202 });
    },
  });
  return {
    url: `${tls ? "https" : "http"}://127.0.0.1:${server.port}/mcp`,
    requests,
    stop: () => server.stop(true),
  };
};

const probe = async (config: McpConfig, env: Record<string, string>) => {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "mcp-transport-probe.ts")], {
    env: { PATH: process.env.PATH ?? "", ...env },
    stdin: new Blob([JSON.stringify(config)]),
    stdout: "pipe",
    stderr: "pipe",
    timeout: 20_000,
  });
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  assert.equal(await child.exited, 0, "probe failed");
  assert.ok(!(stdout + stderr).includes(secret), "probe output holds the credential");
  const outcome = JSON.parse(stdout) as { ok: boolean; tools?: string[]; result?: unknown };
  return { error: "", ...outcome };
};

export const runMcpTransportChecks = async (check: Check, root: string) => {
  await check("insecure MCP endpoints are refused before any request", async () => {
    const guarded = globalThis.fetch;
    let requests = 0;
    globalThis.fetch = Object.assign(
      async () => {
        requests += 1;
        throw new Error("Insecure endpoint reached the network");
      },
      { preconnect: () => {} },
    ) as typeof fetch;
    try {
      for (const [config, reason] of [
        [httpConfig("http://mcp.example.com/mcp", headers), /HTTPS required/],
        [httpConfig("http://mcp.example.com/mcp", { "x-api-key": secret }), /HTTPS required/],
        [httpConfig(`http://mcp.example.com/mcp?key=${secret}`), /HTTPS required/],
        [httpConfig("http://mcp.example.com/mcp"), /HTTPS required/],
        [httpConfig("http://127.0.0.1.example.com/mcp"), /HTTPS required/],
        [httpConfig("http://localhost:8080/mcp"), /HTTPS required/],
        [httpConfig("http://127.0.0.1:8080/mcp", headers), /HTTPS required/],
        [httpConfig(`http://127.0.0.1:8080/mcp?key=${secret}`), /HTTPS required/],
        [httpConfig(`http://127.0.0.1:8080/mcp/${secret}`), /HTTPS required/],
        [httpConfig(`http://127.0.0.1:8080/${secret}/mcp`), /HTTPS required/],
        [httpConfig(`http://127.0.0.1:8080/mcp#${secret}`), /HTTPS required/],
        [httpConfig("ws://mcp.example.com/mcp", headers), /HTTPS required/],
        [httpConfig(`http://ada:${secret}@127.0.0.1:8080/mcp`), /invalid endpoint/],
        [httpConfig(`https://ada:${secret}@mcp.example.com/mcp`), /invalid endpoint/],
        [httpConfig(`mcp.example.com/${secret}`, headers), /invalid endpoint/],
        [
          httpConfig("https://mcp.example.com/mcp", { authorization: `Bearer ${secret}\nx` }),
          /can't protect/,
        ],
        [httpConfig("https://mcp.example.com/mcp", { "bad name": secret }), /invalid headers/],
      ] as const) {
        const error = await connectMcpServer(config).then(
          () => assert.fail("Insecure endpoint connected"),
          (refused: unknown) => refused,
        );
        assert.match(String(error), reason);
        assert.ok(!Bun.inspect(error).includes(secret), "refusal holds the credential");
      }
      assert.equal(requests, 0);
    } finally {
      globalThis.fetch = guarded;
    }
  });

  await check("plain HTTP MCP fixture is reached directly, never through a proxy", async () => {
    const fixture = startFixture();
    let proxied = 0;
    const proxy = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        proxied += 1;
        return new Response(null, { status: 502 });
      },
    });
    try {
      const names = ["http_proxy", "https_proxy", "all_proxy"];
      const proxyEnv = Object.fromEntries(
        [...names, ...names.map((name) => name.toUpperCase())].map((name) => [
          name,
          `http://127.0.0.1:${proxy.port}`,
        ]),
      );
      const outcome = await probe(httpConfig(fixture.url), proxyEnv);
      assert.equal(proxied, 0);
      assert.ok(outcome.ok, outcome.error);
      assert.deepEqual(
        fixture.requests,
        sessionSteps.map((step) => ({ step, authorization: null })),
      );
    } finally {
      fixture.stop();
      proxy.stop(true);
    }
  });

  const directory = join(root, "mcp-tls");
  await mkdir(directory, { mode: 0o700 });
  // Both certificates come from one CA: only the second one names another address.
  const matching = await issueCertificate(directory, "127.0.0.1");
  const mismatched = await issueCertificate(directory, "127.0.0.2");
  const trusted = { NODE_EXTRA_CA_CERTS: join(directory, "ca.crt") };
  const verificationOff = { NODE_TLS_REJECT_UNAUTHORIZED: "0" };

  await check("verified HTTPS MCP server gets the credential for the whole session", async () => {
    const fixture = startFixture(matching);
    try {
      const outcome = await probe(httpConfig(fixture.url, headers), trusted);
      assert.ok(outcome.ok, outcome.error);
      assert.ok(outcome.tools?.includes("mcp__remote__send_message"));
      assert.match(JSON.stringify(outcome.result), /Fixture sent: hello/);
      assert.deepEqual(
        fixture.requests,
        sessionSteps.map((step) => ({ step, authorization: headers.authorization })),
      );
    } finally {
      fixture.stop();
    }
  });

  await check("untrusted or mismatched MCP certificate fails before any request", async () => {
    for (const [certificate, env] of [
      [matching, {}],
      [matching, verificationOff],
      [mismatched, trusted],
      [mismatched, { ...trusted, ...verificationOff }],
    ] as const) {
      const fixture = startFixture(certificate);
      try {
        const outcome = await probe(httpConfig(fixture.url, headers), env);
        assert.equal(outcome.ok, false);
        assert.match(outcome.error, /server certificate not verified/);
        assert.ok(!outcome.error.includes(fixture.url), "diagnostic holds the URL");
        assert.equal(fixture.requests.length, 0);
      } finally {
        fixture.stop();
      }
    }
  });

  await check("MCP redirects are refused at every step", async () => {
    const other = startFixture(matching);
    try {
      for (const step of ["initialize", "tools/list", "tools/call", "DELETE"]) {
        const fixture = startFixture(matching, other.url);
        try {
          const outcome = await probe(
            httpConfig(`${fixture.url}?redirect=${step}`, headers),
            trusted,
          );
          assert.ok(fixture.requests.some((request) => request.step === step));
          // Closing is best effort, so a refused redirect there doesn't undo the finished call.
          if (step === "DELETE") assert.ok(outcome.ok, outcome.error);
          else assert.match(outcome.error, /redirect refused/);
        } finally {
          fixture.stop();
        }
      }
      assert.equal(other.requests.length, 0);
    } finally {
      other.stop();
    }
  });
};
