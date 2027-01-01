import { aboveAudibleFloor, int16ToBytes } from "../../shared/pcm.ts";
import type { PriceTable } from "../../shared/usage.ts";
import { fixtureKey } from "./account.ts";
import { answerPrompt, sayMark } from "./live-protocol.ts";
import { fixtureSessionProvider, liveSessionProvider } from "./usage-file.ts";
import { officialPrices } from "./usage-store.ts";

// GPT-Live and the text model on this computer: no network, no account, no cost. It speaks the
// documented events of the primary WebSocket and the Responses API. Its words come from a script,
// so it shows Boopler's path around the provider, never what the provider hears or decides.

export type FixtureStep = {
  // Milliseconds of microphone sound since the conversation opened.
  readonly atMs: number;
  // A piece of the room's words.
  readonly hear?: string;
  readonly say?: string;
  readonly sayMs?: number;
  // The voice sends its sound this much ahead, so some of it always waits to be played.
  readonly aheadMs?: number;
  // The voice stops talking.
  readonly hush?: boolean;
  // Hands work over. The text model then asks for these tools and says the result.
  readonly turn?: {
    readonly id: string;
    readonly calls?: readonly {
      readonly tool: string;
      readonly args?: Readonly<Record<string, string>>;
    }[];
    // How long the text model takes for each answer.
    readonly ms?: number;
    readonly status?: string;
    readonly say?: string;
    // Said when the last tool refused.
    readonly refused?: string;
  };
  // Sends a provider error event with this code (such as "content_filter").
  readonly error?: string;
  // Ends the session from OpenAI's side with this reason.
  readonly ends?: string;
  // The connection breaks without a word.
  readonly drops?: boolean;
};

export type FixtureScript = {
  // One list per conversation; the last one repeats.
  readonly conversations: readonly (readonly FixtureStep[])[];
  // Optional error code to refuse `session.start` with, per started session.
  readonly startRefused?: readonly (string | undefined)[];
  // How long a web search takes.
  readonly searchMs?: number;
  // The text model refuses every request with this HTTP status.
  readonly textRefuses?: number;
  // The voice session refuses the connection with this HTTP status.
  readonly voiceRefuses?: number;
  // Nothing answers the request to close.
  readonly hangs?: boolean;
  // The end comes without a total.
  readonly withoutTotal?: boolean;
};

type Json = Readonly<Record<string, unknown>>;
type Turn = NonNullable<FixtureStep["turn"]>;

const frameMs = 20;
const rate = 16_000;
// GPT-Live sends a tenth of a second at a time, silence included.
const chunkMs = 100;
const spokenMs = (text: string) => Math.max(400, text.split(/\s+/).length * 260);

const tone = Int16Array.from({ length: (rate / 1_000) * frameMs }, (_, index) =>
  Math.round(6_000 * Math.sin((2 * Math.PI * 400 * index) / rate)),
);
const soundOf = (frames: readonly boolean[]) => {
  const samples = new Int16Array(tone.length * frames.length);
  for (const [index, isLoud] of frames.entries())
    if (isLoud) samples.set(tone, index * tone.length);
  return Buffer.from(int16ToBytes(samples)).toString("base64");
};

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const parse = (text: unknown): Json => {
  try {
    const value: unknown = JSON.parse(String(text));
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
};

const saying = (text: string): Json => ({
  type: "message",
  role: "assistant",
  status: "completed",
  content: [{ type: "output_text", text, annotations: [] }],
});

// OpenAI's real prices under the fixture's own name, so made-up use never mixes with real use.
export const fixturePrices: PriceTable = {
  version: `${officialPrices.version}-fixture`,
  entries: officialPrices.entries
    .filter(({ provider }) => provider === liveSessionProvider)
    .map((entry) => ({ ...entry, provider: fixtureSessionProvider })),
};

export const startLiveFixture = (script?: FixtureScript) => {
  type Data = { readonly id: string };
  const received: Json[] = [];
  const requests: Json[] = [];
  const authorizations: string[] = [];
  const pending: Turn[] = [];
  const delegations = new Map<string, Turn>();
  const working = new Map<string, Turn>();
  const sessions = new Map<
    string,
    {
      readonly hear: (event: Json) => void;
      readonly end: () => void;
    }
  >();
  let started = 0;
  let nextId = 0;
  const newId = (prefix: string) => `${prefix}_fixture_${(nextId += 1)}`;

  const openSession = (id: string, send: (event: Json) => void, drop: () => void) => {
    let steps: readonly FixtureStep[] = [];
    let isOpen = false;
    let micMs = 0;
    let sentMs = 0;
    let reportedS = 0;
    let speaker: ReturnType<typeof setInterval> | undefined;
    type Speech = {
      readonly pieces: readonly string[];
      frames: number;
      readonly total: number;
      said: number;
    };
    let speech: Speech[] = [];
    let aheadMs = 0;
    // Practice without a script: whoever talks gets an answer after a short pause.
    let loudMs = 0;
    let quietMs = 0;
    let practised = 0;

    const words = (who: "input" | "output", delta: string, atMs: number) =>
      send({
        type: `session.${who}_transcript.delta`,
        event_id: newId("event"),
        delta,
        start_ms: Math.max(0, Math.round(atMs) - 200),
        end_ms: Math.round(atMs),
      });
    const say = (text: string, ms = spokenMs(text)) => {
      const pieces = text.match(/\s*\S+(?:\s+\S+){0,2}/g) ?? [text];
      const total = Math.round(ms / frameMs);
      speech = [...speech, { pieces, frames: total, total, said: 0 }];
    };
    const finish = (reason: string) => {
      if (!isOpen) return;
      isOpen = false;
      clearInterval(speaker);
      const seconds = Math.ceil(micMs / 1_000);
      send({
        type: "session.closed",
        event_id: newId("event"),
        reason,
        session: { id },
        ...(script?.withoutTotal ? {} : { usage: { seconds } }),
      });
      drop();
    };

    const sendSound = () => {
      const length = Math.round((chunkMs + aheadMs) / frameMs);
      aheadMs = 0;
      const frames = Array.from({ length }, () => {
        sentMs += frameMs;
        const [now] = speech;
        if (!now) return false;
        // The words come a little ahead of the last sound, in pieces spread over it.
        const due = Math.ceil((1 - (now.frames - 1) / now.total) * now.pieces.length);
        for (; now.said < due; now.said += 1) words("output", now.pieces[now.said]!, sentMs);
        now.frames -= 1;
        if (now.frames <= 0) speech = speech.slice(1);
        return true;
      });
      send({
        type: "session.output_audio.delta",
        event_id: newId("event"),
        delta: soundOf(frames),
      });
    };

    const play = (step: FixtureStep) => {
      if (step.hear) words("input", step.hear, micMs);
      if (step.hush) speech = [];
      if (step.say !== undefined) say(step.say, step.sayMs);
      aheadMs += step.aheadMs ?? 0;
      if (step.turn) {
        const delegation = newId("delegation");
        delegations.set(delegation, step.turn);
        pending.push(step.turn);
        send({
          type: "session.delegation.created",
          event_id: newId("event"),
          offset_ms: Math.round(micMs),
          delegation: { id: delegation, target: "client" },
        });
      }
      if (step.error)
        send({
          type: "error",
          event_id: newId("event"),
          error: { code: step.error, message: step.error },
        });
      if (step.drops) {
        isOpen = false;
        clearInterval(speaker);
        drop();
      }
      if (step.ends) finish(step.ends);
    };

    const practise = (isLoud: boolean) => {
      if (isLoud) {
        loudMs += frameMs;
        quietMs = 0;
        if (loudMs === 200) {
          speech = [];
          words("input", `Practice question ${practised + 1}`, micMs);
        }
        return;
      }
      quietMs += frameMs;
      if (quietMs < 900) return;
      if (loudMs >= 200) {
        practised += 1;
        say("I heard you. This was only practice.", 2_500);
      }
      loudMs = 0;
    };

    const hearSound = (pcm16: Uint8Array) => {
      const ms = pcm16.byteLength / 32;
      micMs += ms;
      if (!script) practise(aboveAudibleFloor(pcm16));
      for (let [next] = steps; next && next.atMs <= micMs; [next] = steps) {
        if (!isOpen) break;
        steps = steps.slice(1);
        play(next);
      }
      if (micMs - reportedS * 1_000 >= 5_000) {
        reportedS = Math.floor(micMs / 1_000);
        send({
          type: "session.usage.updated",
          event_id: newId("event"),
          usage: { seconds: reportedS },
        });
      }
    };

    const hear = (event: Json) => {
      if (event.type === "session.start") {
        const index = started;
        started += 1;
        const refusedCode = script?.startRefused?.[index];
        if (refusedCode) {
          send({
            type: "error",
            event_id: newId("event"),
            error: { code: refusedCode, message: refusedCode },
          });
          drop();
          return;
        }
        isOpen = true;
        steps = script?.conversations[Math.min(index, script.conversations.length - 1)] ?? [];
        pending.splice(0);
        const asked = isRecord(event.session) ? event.session : {};
        const { input: _, instructions: __, ...confirmed } = asked;
        send({
          type: "session.started",
          event_id: newId("event"),
          session: { ...confirmed, id, status: "active" },
        });
        speaker = setInterval(sendSound, chunkMs);
        return;
      }
      if (!isOpen) return;
      if (event.type === "session.close") {
        if (!script?.hangs) finish("close_requested");
        return;
      }
      if (event.type === "session.input_audio.append")
        return hearSound(new Uint8Array(Buffer.from(String(event.audio), "base64")));
      const kind = /^session\.(commentary|thinking|instructions)\.append$/.exec(
        String(event.type),
      )?.[1];
      if (!kind) return;
      send({
        type: `session.${kind}.appended`,
        event_id: newId("event"),
        client_event_id: event.event_id,
      });
      // Told without a request to the text model: the host had nobody to work for.
      const turn = delegations.get(String(event.delegation_id));
      if (turn && pending.includes(turn)) pending.splice(pending.indexOf(turn), 1);
      if (kind !== "commentary") return;
      const text = String(event.content);
      if (!script && text === answerPrompt)
        return say("That was on your press. This was only practice.", 2_500);
      say(text.startsWith(sayMark) ? text.slice(sayMark.length).trim() : text);
    };
    return {
      hear,
      end: () => clearInterval(speaker),
    };
  };

  const usageOf = (body: Json, text: string) => {
    const [input, output] = [JSON.stringify(body).length, text.length].map((chars) =>
      Math.ceil(chars / 4),
    ) as [number, number];
    return {
      input_tokens: input,
      input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
      output_tokens: output,
      total_tokens: input + output,
    };
  };
  const answer = (body: Json, output: readonly Json[]) =>
    Response.json({
      id: newId("resp"),
      object: "response",
      status: "completed",
      model: body.model,
      output,
      usage: usageOf(body, JSON.stringify(output)),
    });
  const search = async (body: Json) => {
    await Bun.sleep(script?.searchMs ?? 0);
    return answer(body, [
      {
        type: "web_search_call",
        id: newId("search"),
        status: "completed",
        action: {
          type: "search",
          query: body.input,
          sources: [{ type: "url", url: "https://weather.example.com/" }],
        },
      },
      {
        type: "message",
        role: "assistant",
        content: [
          {
            type: "output_text",
            text: "Light snow today.",
            annotations: [
              { type: "url_citation", url: "https://weather.example.com/", title: "Weather" },
            ],
          },
        ],
      },
    ]);
  };

  // The next step of the work: its first tool, then the next one, then what to say.
  const work = async (body: Json) => {
    const all = list(body.input).filter(isRecord);
    // Whatever comes before the date and the time belongs to an earlier request.
    const input = all.slice(all.findLastIndex(({ role }) => role === "developer") + 1);
    const results = input.filter(({ type }) => type === "function_call_output");
    const first = input.find(({ type }) => type === "function_call");
    const turn = first ? working.get(String(first.call_id)) : pending.shift();
    if (!turn) return answer(body, [saying("There is nothing to do.")]);
    await Bun.sleep(turn.ms ?? 0);
    if (turn.status === "failed")
      return Response.json({ error: { code: "server_error" } }, { status: 500 });
    const call = turn.calls?.[results.length];
    if (call) {
      const callId = `${turn.id}-${results.length}`;
      working.set(callId, turn);
      return answer(body, [
        {
          type: "function_call",
          id: newId("call"),
          call_id: callId,
          name: call.tool,
          arguments: JSON.stringify(call.args ?? {}),
        },
      ]);
    }
    const last = String(results.at(-1)?.output ?? "");
    // A result is data, and a refusal is a sentence.
    const isRefused = last !== "" && !/^(?:[[{"]|Public web result)/.test(last);
    return answer(body, [saying((isRefused && turn.refused) || turn.say || "Done.")]);
  };

  const respond = async (request: Request) => {
    const body = parse(await request.text());
    requests.push(body);
    if (request.headers.get("authorization") !== `Bearer ${fixtureKey}`)
      return Response.json({ error: { code: "invalid_api_key" } }, { status: 401 });
    if (script?.textRefuses)
      return Response.json({ error: { code: "refused" } }, { status: script.textRefuses });
    if (body.tool_choice === "required") return search(body);
    return work(body);
  };

  const server = Bun.serve<Data>({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request, self) => {
      if (new URL(request.url).pathname === "/v1/responses") return respond(request);
      authorizations.push(request.headers.get("authorization") ?? "");
      if (script?.voiceRefuses) return new Response(undefined, { status: script.voiceRefuses });
      // Unique also across starts, like OpenAI's: a cost record belongs to one session for good.
      return self.upgrade(request, { data: { id: `live_fixture_${crypto.randomUUID()}` } })
        ? undefined
        : new Response(undefined, { status: 400 });
    },
    websocket: {
      open: (socket) => {
        const { id } = socket.data;
        sessions.set(
          id,
          openSession(
            id,
            (event) => void socket.send(JSON.stringify(event)),
            () => socket.close(),
          ),
        );
      },
      message: (socket, raw) => {
        const event = parse(raw);
        if (event.type !== "session.input_audio.append") received.push(event);
        sessions.get(socket.data.id)?.hear(event);
      },
      close: (socket) => {
        sessions.get(socket.data.id)?.end();
        sessions.delete(socket.data.id);
      },
    },
  });

  return {
    url: `ws://127.0.0.1:${server.port}/v1/live/sessions`,
    responsesUrl: `http://127.0.0.1:${server.port}/v1/responses`,
    // Everything the voice session was sent, in order, without the sound.
    received: (): readonly Json[] => received,
    // Every request to the text model.
    requests: (): readonly Json[] => requests,
    authorizations: (): readonly string[] => authorizations,
    openSessions: () => sessions.size,
    stop: () => server.stop(true),
  };
};

export type LiveFixture = ReturnType<typeof startLiveFixture>;
