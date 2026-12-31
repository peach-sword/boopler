import type { ServerWebSocket } from "bun";

import { int16ToBytes, realtimeSampleRate } from "../../shared/pcm.ts";

// A local stand-in for the Realtime WebSocket. It speaks the event subset the
// official engine uses, with scripted transcripts and synthetic tone audio.
// Nothing leaves this machine.

export type FixtureCall = { readonly name: string; readonly args: Record<string, string> };
export type FixturePlan = { readonly say?: string; readonly call?: FixtureCall };
export type FixtureOutput = { readonly name: string; readonly output: string };

export type RealtimeFixtureOptions = {
  readonly key: string;
  readonly transcript?: () => string;
  readonly plan?: (transcript: string, outputs: readonly FixtureOutput[]) => FixturePlan;
  readonly firstAudioMs?: number;
  readonly chunkMs?: number;
  // The time between two pieces of answer audio. Without it an answer is complete almost at once.
  readonly chunkEveryMs?: number;
  // Timing checks only: a one-way network delay in each direction, a delay before the
  // WebSocket upgrade, and spoken answers as one tone per sentence at rising pitch with a
  // short pause between, at their full length, so order and completeness can be checked.
  readonly latencyMs?: number;
  readonly connectMs?: number;
  readonly sentences?: boolean;
};

// A scripted run of the provider's own speech detection, counted on the audio sent after the
// script was armed. A stop commits the buffered audio as its own item, unless told not to.
// audioMs reports another offset, such as one before the turn's audio for a stale event.
export type FixtureVadStep = {
  readonly kind: "start" | "stop";
  readonly atMs: number;
  readonly audioMs?: number;
  readonly delayMs?: number;
  readonly commit?: boolean;
  readonly withoutStart?: boolean;
  readonly respond?: boolean;
};

export type FixtureMark = {
  readonly connection: number;
  readonly mark: "commit" | "create" | "first-delta" | "done" | "cancel";
  readonly at: number;
  readonly inputBytes?: number;
  readonly outputBytes?: number;
};

export const sentenceToneHz = (index: number) => 300 + 60 * index;
export const sentencePauseMs = 120;
export const sentenceToneMs = (sentence: string) =>
  Math.max(300, sentence.split(/\s+/).length * 120);

// One item of the conversation the stand-in keeps, as the model would see it. Audio counts what
// the item holds; the audio itself is in inputs().
export type FixtureItem = {
  readonly id: string;
  readonly kind: "user" | "assistant" | "call" | "output";
  readonly text: string;
  readonly audioBytes?: number;
};
// What the stand-in did, in order: commits, requests, ends, deletions and cleared buffers.
export type FixtureStep = {
  readonly connection: number;
  readonly at: number;
  readonly step:
    | "commit"
    | "create"
    | "cancel"
    | "cancel-lost"
    | "done"
    | "delete"
    | "delete-refused"
    | "clear";
  readonly id?: string;
  readonly status?: string;
  readonly inputBytes?: number;
  // The conversation this request answers.
  readonly context?: readonly FixtureItem[];
};

type Running = {
  readonly id: string;
  timer?: ReturnType<typeof setTimeout>;
  done: boolean;
  readonly output: Record<string, unknown>[];
};

// Everything a real Realtime session keeps per connection: its input buffer,
// last transcript, running response, pending tool outputs and call names.
type Session = {
  inputBytes: number;
  input: Buffer[];
  conversation: FixtureItem[];
  lastTranscript: string;
  running: Running | undefined;
  readonly outputs: FixtureOutput[];
  readonly calls: Map<string, string>;
  silentSeeds?: boolean;
  audioMs: number;
  detecting?: boolean;
  transcribing?: boolean;
  vad?: { base?: number; readonly steps: FixtureVadStep[]; item?: string };
};

// How the next question's transcription is reported. Usage defaults to the documented token
// report; null leaves it out. withhold sends nothing until release() of releaseTranscriptions.
export type FixtureTranscription = {
  readonly usage?: Readonly<Record<string, unknown>> | null;
  readonly failed?: boolean;
  readonly repeat?: boolean;
  readonly withhold?: boolean;
};

export const fixtureTranscriptionUsage = {
  type: "tokens",
  total_tokens: 45,
  input_tokens: 32,
  input_token_details: { text_tokens: 0, audio_tokens: 32 },
  output_tokens: 13,
};

type Data = { readonly connection: number; readonly session: Session };

export type Spoken = { readonly connection: number; readonly text: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const toneMs = (text: string) => Math.max(300, Math.min(4_000, text.split(/\s+/).length * 120));

const toneSamples = (ms: number, hz = 330) => {
  const samples = Math.round((realtimeSampleRate * ms) / 1000);
  return Int16Array.from({ length: samples }, (_, index) =>
    Math.round(5_000 * Math.sin((2 * Math.PI * hz * index) / realtimeSampleRate)),
  );
};

const tone = (ms: number) => int16ToBytes(toneSamples(ms));

export const splitSentences = (text: string) =>
  text
    .match(/[^.!?]+[.!?]*/g)
    ?.map((part) => part.trim())
    .filter(Boolean) ?? [text];

const sentenceTones = (text: string) => {
  const parts = splitSentences(text).flatMap((sentence, index) => [
    ...(index ? [new Int16Array(Math.round((realtimeSampleRate * sentencePauseMs) / 1000))] : []),
    toneSamples(sentenceToneMs(sentence), sentenceToneHz(index)),
  ]);
  const joined = new Int16Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return int16ToBytes(joined);
};

const exactText = (instructions: string) => {
  const match = /nothing else: ("(?:[^"\\]|\\.)*")$/.exec(instructions);
  if (!match) return undefined;
  try {
    return JSON.parse(match[1]!) as string;
  } catch {
    return undefined;
  }
};

export const defaultFixturePlan = (
  transcript: string,
  outputs: readonly FixtureOutput[],
): FixturePlan => {
  if (outputs.length) return { say: `Here is what I found. ${outputs[0]!.output.slice(0, 160)}` };
  return { say: transcript ? "Fixture reply ready." : "I didn't catch that." };
};

export const startRealtimeFixture = (options: RealtimeFixtureOptions) => {
  let connections = 0;
  let expireNext = false;
  let failNext: string | undefined;
  let refuseSeed: string | undefined;
  let withholdSeeds = false;
  let incompleteNext = false;
  let refuseUpgrade: number | undefined;
  let repeatDone = false;
  let omitUsage = false;
  let dropOnCreate = false;
  let refuseCreate: string | undefined;
  let refuseCommit: string | undefined;
  let refuseDelete: string | undefined;
  let silentDelete = false;
  let silentClear = false;
  let loseCancel = false;
  let createdDelayMs = 0;
  let committedDelayMs = 0;
  const taken: FixtureStep[] = [];
  const inputs: { readonly connection: number; readonly item: string; readonly audio: Buffer }[] =
    [];
  const noteStep = (ws: ServerWebSocket<Data>, entry: Omit<FixtureStep, "connection" | "at">) =>
    void taken.push({ connection: ws.data.connection, at: performance.now(), ...entry });
  const events: string[] = [];
  const marks: FixtureMark[] = [];
  const mark = (ws: ServerWebSocket<Data>, entry: Omit<FixtureMark, "connection" | "at">) =>
    marks.push({ connection: ws.data.connection, at: performance.now(), ...entry });
  const latencyMs = options.latencyMs ?? 0;
  const truncations: { readonly item: string; readonly audioEndMs: number }[] = [];
  const seeded: { readonly role: string; readonly text: string; readonly connection: number }[] =
    [];
  const sessions: {
    readonly connection: number;
    readonly tools: readonly string[];
    readonly turnDetection: unknown;
    readonly transcription: unknown;
  }[] = [];
  let transcriptionNext: FixtureTranscription = {};
  let effectiveTranscription: { readonly value: unknown } | undefined;
  const withheld: (() => void)[] = [];
  let vadNext: FixtureVadStep[] | undefined;
  const deleted: { readonly connection: number; readonly item: string }[] = [];
  let effectiveVad: { readonly value: unknown } | undefined;
  const spoken: Spoken[] = [];
  const sockets = new Set<ServerWebSocket<Data>>();
  // Response IDs differ across starts, as the provider's do, so a profile's
  // usage record never mistakes a new answer after a restart for a repeat.
  const start = crypto.randomUUID().slice(0, 8);
  let responses = 0;
  let items = 0;
  const plan = options.plan ?? defaultFixturePlan;

  const sendNow = (ws: ServerWebSocket<Data>, event: Record<string, unknown>) => {
    if (ws.readyState === 1) ws.sendText(JSON.stringify(event));
  };
  const send = (ws: ServerWebSocket<Data>, event: Record<string, unknown>) => {
    if (!latencyMs) return sendNow(ws, event);
    setTimeout(() => sendNow(ws, event), latencyMs);
  };

  const finishResponse = (
    ws: ServerWebSocket<Data>,
    current: Running,
    status: string,
    extra: Record<string, unknown> = {},
  ) => {
    if (current.done) return;
    current.done = true;
    clearTimeout(current.timer);
    if (ws.data.session.running === current) ws.data.session.running = undefined;
    const done = {
      type: "response.done",
      response: {
        id: current.id,
        status,
        output: current.output,
        ...extra,
        ...(omitUsage
          ? {}
          : {
              usage: {
                input_tokens: 120,
                output_tokens: 80,
                input_token_details: {
                  audio_tokens: 60,
                  text_tokens: 60,
                  cached_tokens: 40,
                  cached_tokens_details: { text_tokens: 40, audio_tokens: 0 },
                },
                output_token_details: { audio_tokens: 70, text_tokens: 10 },
              },
            }),
      },
    };
    omitUsage = false;
    mark(ws, { mark: status === "cancelled" ? "cancel" : "done" });
    noteStep(ws, { step: "done", id: current.id, status });
    send(ws, done);
    if (repeatDone) {
      repeatDone = false;
      send(ws, done);
    }
  };

  // The item joins the conversation when it begins, so a cancelled answer stays there until it is
  // deleted, as at the provider.
  const addOutput = (
    ws: ServerWebSocket<Data>,
    current: Running,
    item: FixtureItem,
    shape: Record<string, unknown>,
  ) => {
    ws.data.session.conversation.push(item);
    current.output.push({ id: item.id, ...shape });
    send(ws, {
      type: "response.output_item.added",
      response_id: current.id,
      output_index: current.output.length - 1,
      item: { id: item.id, ...shape },
    });
  };

  const speak = (ws: ServerWebSocket<Data>, current: Running, text: string, then: () => void) => {
    const item = `item_a${start}_${++items}`;
    addOutput(
      ws,
      current,
      { id: item, kind: "assistant", text },
      { type: "message", role: "assistant" },
    );
    spoken.push({ connection: ws.data.connection, text });
    const audio = options.sentences ? sentenceTones(text) : tone(toneMs(text));
    const chunk = Math.round((realtimeSampleRate * (options.chunkMs ?? 100)) / 1000) * 2;
    let offset = 0;
    const next = () => {
      if (current.done) return;
      if (offset >= audio.byteLength) {
        send(ws, {
          type: "response.output_audio_transcript.done",
          response_id: current.id,
          item_id: item,
          transcript: text,
        });
        then();
        return;
      }
      if (offset === 0) mark(ws, { mark: "first-delta", outputBytes: audio.byteLength });
      send(ws, {
        type: "response.output_audio.delta",
        response_id: current.id,
        item_id: item,
        delta: Buffer.from(audio.subarray(offset, offset + chunk)).toString("base64"),
      });
      offset += chunk;
      current.timer = setTimeout(next, options.chunkEveryMs ?? 2);
    };
    current.timer = setTimeout(next, options.firstAudioMs ?? 20);
  };

  const transcribe = (ws: ServerWebSocket<Data>, item: string, transcript: string) => {
    if (!ws.data.session.transcribing) return;
    const how = transcriptionNext;
    transcriptionNext = {};
    const report = {
      type: `conversation.item.input_audio_transcription.${how.failed ? "failed" : "completed"}`,
      item_id: item,
      content_index: 0,
      ...(how.failed ? { error: { code: "transcription_failed" } } : { transcript }),
      ...(how.failed || how.usage === null
        ? {}
        : { usage: how.usage ?? fixtureTranscriptionUsage }),
    };
    const emit = () => {
      send(ws, report);
      if (how.repeat) send(ws, report);
    };
    if (how.withhold) withheld.push(emit);
    else setTimeout(emit, 5);
  };

  const commitInput = (ws: ServerWebSocket<Data>, item: string, text: string) => {
    const { session } = ws.data;
    const audio = Buffer.concat(session.input.splice(0));
    session.inputBytes = 0;
    session.conversation.push({ id: item, kind: "user", text, audioBytes: audio.byteLength });
    inputs.push({ connection: ws.data.connection, item, audio });
    noteStep(ws, { step: "commit", id: item, inputBytes: audio.byteLength });
  };

  // Emits the scripted speech events whose audio has arrived, in order.
  const detect = (ws: ServerWebSocket<Data>) => {
    const { session } = ws.data;
    const vad = session.vad;
    if (!vad || vad.base === undefined) return;
    while (vad.steps.length && session.audioMs - vad.base >= vad.steps[0]!.atMs) {
      const step = vad.steps.shift()!;
      const offset = Math.round(vad.base + (step.audioMs ?? step.atMs));
      if (step.kind === "start" || step.withoutStart) vad.item = `item_v${start}_${++items}`;
      const item = vad.item!;
      const emit = () => {
        if (step.kind === "start") {
          send(ws, {
            type: "input_audio_buffer.speech_started",
            audio_start_ms: offset,
            item_id: item,
          });
          return;
        }
        send(ws, {
          type: "input_audio_buffer.speech_stopped",
          audio_end_ms: offset,
          item_id: item,
        });
        if (step.commit === false) return;
        commitInput(ws, item, `segment ${item}`);
        send(ws, { type: "input_audio_buffer.committed", item_id: item, previous_item_id: null });
        transcribe(ws, item, `segment ${item}`);
        if (step.respond) respond(ws, {});
      };
      if (step.delayMs) setTimeout(emit, step.delayMs);
      else emit();
    }
    if (!vad.steps.length) session.vad = undefined;
  };

  const respond = (ws: ServerWebSocket<Data>, request: Record<string, unknown>) => {
    const { session } = ws.data;
    const current: Running = { id: `resp_${start}_${++responses}`, done: false, output: [] };
    session.running = current;
    noteStep(ws, { step: "create", id: current.id, context: [...session.conversation] });
    const announce = () => {
      send(ws, { type: "response.created", response: { id: current.id, status: "in_progress" } });
      if (!current.done) answer(ws, request, current);
    };
    if (!createdDelayMs) return announce();
    current.timer = setTimeout(announce, createdDelayMs);
    createdDelayMs = 0;
  };

  const answer = (
    ws: ServerWebSocket<Data>,
    request: Record<string, unknown>,
    current: Running,
  ) => {
    const { session } = ws.data;
    if (failNext) {
      const code = failNext;
      failNext = undefined;
      finishResponse(ws, current, "failed", { status_details: { error: { code } } });
      return;
    }
    const instructions = isRecord(request.response) ? request.response.instructions : undefined;
    const exact = typeof instructions === "string" ? exactText(instructions) : undefined;
    const fresh = session.outputs.splice(0);
    const next: FixturePlan =
      exact !== undefined ? { say: exact } : plan(session.lastTranscript, fresh);
    const complete = () => {
      if (next.call) {
        const callId = `call_${responses}`;
        const item = `item_c${start}_${++items}`;
        session.calls.set(callId, next.call.name);
        addOutput(
          ws,
          current,
          { id: item, kind: "call", text: next.call.name },
          { type: "function_call", call_id: callId, name: next.call.name },
        );
        send(ws, {
          type: "response.function_call_arguments.done",
          response_id: current.id,
          item_id: item,
          call_id: callId,
          name: next.call.name,
          arguments: JSON.stringify(next.call.args),
        });
      }
      const status = incompleteNext ? "incomplete" : "completed";
      incompleteNext = false;
      finishResponse(ws, current, status);
    };
    if (next.say) speak(ws, current, next.say, complete);
    else complete();
  };

  const receive = (ws: ServerWebSocket<Data>, event: Record<string, unknown>) => {
    const type = String(event.type);
    const { session } = ws.data;
    events.push(type);
    if (expireNext) {
      expireNext = false;
      send(ws, {
        type: "error",
        error: { type: "invalid_request_error", code: "session_expired" },
      });
      ws.close(1000, "expired");
      return;
    }
    if (type === "session.update") {
      const update = isRecord(event.session) ? event.session : {};
      const tools = Array.isArray(update.tools) ? update.tools : [];
      const input =
        isRecord(update.audio) && isRecord(update.audio.input) ? update.audio.input : {};
      const turnDetection = "turn_detection" in input ? input.turn_detection : undefined;
      const transcription = "transcription" in input ? input.transcription : undefined;
      session.detecting = isRecord(turnDetection);
      session.transcribing = isRecord(transcription);
      sessions.push({
        connection: ws.data.connection,
        tools: tools.map((tool) => (isRecord(tool) ? String(tool.name) : "")),
        turnDetection,
        transcription,
      });
      const effective = effectiveVad ? effectiveVad.value : (turnDetection ?? null);
      effectiveVad = undefined;
      const heard = effectiveTranscription ? effectiveTranscription.value : (transcription ?? null);
      effectiveTranscription = undefined;
      send(ws, {
        type: "session.updated",
        session: {
          audio: {
            input: {
              turn_detection: effective,
              transcription: heard,
              ...("noise_reduction" in input ? { noise_reduction: input.noise_reduction } : {}),
            },
            output: { format: { type: "audio/pcm", rate: realtimeSampleRate } },
          },
        },
      });
      return;
    }
    if (type === "input_audio_buffer.append") {
      const audio = Buffer.from(String(event.audio ?? ""), "base64");
      const bytes = audio.byteLength;
      if (vadNext && !session.vad) {
        session.vad = { steps: vadNext };
        vadNext = undefined;
      }
      if (session.vad) session.vad.base ??= session.audioMs;
      session.inputBytes += bytes;
      session.input.push(audio);
      session.audioMs += (bytes / 2 / realtimeSampleRate) * 1000;
      detect(ws);
      return;
    }
    if (type === "input_audio_buffer.clear") {
      noteStep(ws, { step: "clear", inputBytes: session.inputBytes });
      session.inputBytes = 0;
      session.input.length = 0;
      if (!silentClear) send(ws, { type: "input_audio_buffer.cleared" });
      return;
    }
    if (type === "input_audio_buffer.commit") {
      if (refuseCommit) {
        const code = refuseCommit;
        refuseCommit = undefined;
        send(ws, { type: "error", error: { code, event_id: event.event_id } });
        return;
      }
      // With speech detection on, the provider refuses a commit of under 100 ms, as it does
      // when its own detection already committed the audio.
      const least = session.detecting ? (realtimeSampleRate / 10) * 2 : 1;
      if (session.inputBytes < least) {
        send(ws, {
          type: "error",
          error: { code: "input_audio_buffer_commit_empty", event_id: event.event_id },
        });
        return;
      }
      mark(ws, { mark: "commit", inputBytes: session.inputBytes });
      const item = `item_u${start}_${++items}`;
      const transcript = options.transcript?.() ?? "Fixture question";
      commitInput(ws, item, transcript);
      session.vad = undefined;
      session.lastTranscript = transcript;
      const confirm = () => {
        send(ws, { type: "input_audio_buffer.committed", item_id: item });
        transcribe(ws, item, transcript);
      };
      if (committedDelayMs) setTimeout(confirm, committedDelayMs);
      else confirm();
      committedDelayMs = 0;
      return;
    }
    if (type === "conversation.item.create" && isRecord(event.item)) {
      const { item } = event;
      if (item.type === "function_call_output") {
        session.outputs.push({
          name: session.calls.get(String(item.call_id)) ?? "unknown",
          output: String(item.output),
        });
        session.conversation.push({
          id: `item_o${start}_${++items}`,
          kind: "output",
          text: String(item.output),
        });
      }
      if (item.type === "message" && Array.isArray(item.content)) {
        if (refuseSeed) {
          const code = refuseSeed;
          refuseSeed = undefined;
          send(ws, { type: "error", error: { code, event_id: event.event_id } });
          return;
        }
        seeded.push({
          connection: ws.data.connection,
          role: String(item.role),
          text: item.content.map((part) => (isRecord(part) ? String(part.text) : "")).join(" "),
        });
        session.conversation.push({
          id: typeof item.id === "string" ? item.id : `item_seed_${seeded.length}`,
          kind: item.role === "user" ? "user" : "assistant",
          text: seeded.at(-1)!.text,
        });
        if (withholdSeeds) {
          withholdSeeds = false;
          session.silentSeeds = true;
        }
        if (!session.silentSeeds)
          send(ws, {
            type: "conversation.item.added",
            item: {
              id: typeof item.id === "string" ? item.id : `item_seed_${seeded.length}`,
              type: "message",
              role: item.role,
            },
          });
      }
      return;
    }
    if (type === "conversation.item.delete") {
      const item = String(event.item_id);
      const at = session.conversation.findIndex(({ id }) => id === item);
      if (refuseDelete || at < 0) {
        const code = refuseDelete ?? "item_not_found";
        refuseDelete = undefined;
        noteStep(ws, { step: "delete-refused", id: item });
        send(ws, { type: "error", error: { code, event_id: event.event_id } });
        return;
      }
      session.conversation.splice(at, 1);
      noteStep(ws, { step: "delete", id: item });
      deleted.push({ connection: ws.data.connection, item });
      if (silentDelete) return;
      send(ws, { type: "conversation.item.deleted", item_id: event.item_id });
      return;
    }
    if (type === "conversation.item.truncate") {
      truncations.push({ item: String(event.item_id), audioEndMs: Number(event.audio_end_ms) });
      return;
    }
    if (type === "response.create") {
      mark(ws, { mark: "create" });
      if (refuseCreate || session.running) {
        const code = refuseCreate ?? "conversation_already_has_active_response";
        refuseCreate = undefined;
        send(ws, { type: "error", error: { code, event_id: event.event_id } });
        return;
      }
      if (!dropOnCreate) return respond(ws, event);
      dropOnCreate = false;
      ws.close(1011, "dropped");
      return;
    }
    if (type === "response.cancel") {
      const current = session.running;
      if (!current) {
        send(ws, {
          type: "error",
          error: { code: "response_cancel_not_active", event_id: event.event_id },
        });
        return;
      }
      if (loseCancel) {
        loseCancel = false;
        noteStep(ws, { step: "cancel-lost", id: current.id });
        return;
      }
      noteStep(ws, { step: "cancel", id: current.id });
      finishResponse(ws, current, "cancelled");
    }
  };

  const server = Bun.serve<Data>({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request, srv) => {
      if (options.connectMs) await Bun.sleep(options.connectMs);
      if (request.headers.get("authorization") !== `Bearer ${options.key}`)
        return new Response(null, { status: 401 });
      if (refuseUpgrade !== undefined) {
        const status = refuseUpgrade;
        refuseUpgrade = undefined;
        return new Response(null, { status });
      }
      const session: Session = {
        inputBytes: 0,
        input: [],
        conversation: [],
        lastTranscript: "",
        running: undefined,
        outputs: [],
        calls: new Map(),
        audioMs: 0,
      };
      if (srv.upgrade(request, { data: { connection: ++connections, session } })) return undefined;
      return new Response(null, { status: 426 });
    },
    websocket: {
      open: (ws) => {
        sockets.add(ws);
        send(ws, { type: "session.created", session: {} });
      },
      message: (ws, raw) => {
        try {
          const event: unknown = JSON.parse(String(raw));
          if (!isRecord(event)) return;
          if (latencyMs) setTimeout(() => receive(ws, event), latencyMs);
          else receive(ws, event);
        } catch {
          ws.close(1003, "bad json");
        }
      },
      close: (ws) => {
        sockets.delete(ws);
        const { running } = ws.data.session;
        if (running) {
          clearTimeout(running.timer);
          running.done = true;
          ws.data.session.running = undefined;
        }
      },
    },
  });

  return {
    url: `ws://127.0.0.1:${server.port}/v1/realtime`,
    connections: () => connections,
    events: () => [...events],
    marks: () => [...marks],
    truncations: () => [...truncations],
    deleted: () => [...deleted],
    seeded: () => [...seeded],
    sessions: () => [...sessions],
    spoken: () => [...spoken],
    open: () => sockets.size,
    expireNext: () => {
      expireNext = true;
    },
    failNext: (code: string) => {
      failNext = code;
    },
    refuseNextSeed: (code: string) => {
      refuseSeed = code;
    },
    // The next session that gets earlier dialogue never acknowledges it.
    withholdNextSeeds: () => {
      withholdSeeds = true;
    },
    incompleteNext: () => {
      incompleteNext = true;
    },
    // The provider's speech detection on the next audio sent: its scripted events.
    scriptVad: (steps: readonly FixtureVadStep[]) => {
      vadNext = [...steps];
    },
    // The next session reports these turn detection settings instead of the requested ones.
    reportNextVad: (value: unknown) => {
      effectiveVad = { value };
    },
    // The next session reports this transcription setting; undefined leaves it out.
    reportNextTranscriptionSetting: (value: unknown) => {
      effectiveTranscription = { value };
    },
    transcribeNext: (how: FixtureTranscription) => {
      transcriptionNext = how;
    },
    releaseTranscriptions: () => {
      for (const emit of withheld.splice(0)) emit();
    },
    // An event the provider sends on its own to every open session.
    sendAll: (event: Record<string, unknown>) => {
      for (const ws of sockets) send(ws, event);
    },
    // The next connection attempt gets this HTTP status instead of an upgrade.
    refuseNextUpgrade: (status: number) => {
      refuseUpgrade = status;
    },
    // The next response.done is sent twice, as a repeated delivery would.
    repeatNextDone: () => {
      repeatDone = true;
    },
    // The next response.done carries no usage object.
    omitNextUsage: () => {
      omitUsage = true;
    },
    // The next response.create closes its connection before any acknowledgement.
    dropNextCreate: () => {
      dropOnCreate = true;
    },
    steps: () => [...taken],
    // Every committed question part, with its audio as the provider got it.
    inputs: () => [...inputs],
    // What the newest session's conversation holds now.
    conversation: () => [...([...sockets].at(-1)?.data.session.conversation ?? [])],
    // The next response.create, commit or deletion is refused with this code.
    refuseNextCreate: (code: string) => {
      refuseCreate = code;
    },
    refuseNextCommit: (code: string) => {
      refuseCommit = code;
    },
    refuseNextDelete: (code: string) => {
      refuseDelete = code;
    },
    // Deletions or cleared buffers go through without their acknowledgement.
    silentDeletes: (silent: boolean) => {
      silentDelete = silent;
    },
    silentClears: (silent: boolean) => {
      silentClear = silent;
    },
    // The next response.cancel never arrives.
    loseNextCancel: () => {
      loseCancel = true;
    },
    // The next commit is confirmed this much later than it was taken.
    delayNextCommitted: (ms: number) => {
      committedDelayMs = ms;
    },
    // The next response is announced this much later than it began.
    delayNextCreated: (ms: number) => {
      createdDelayMs = ms;
    },
    dropAll: () => {
      for (const ws of sockets) ws.close(1011, "dropped");
    },
    stop: () => server.stop(true),
  };
};
