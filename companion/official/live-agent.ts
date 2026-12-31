import { helperWords, ownInstructions } from "../../shared/live-words.ts";
import type { StartupItem } from "../../shared/memory/startup.ts";
import type { ConversationCore, CoreRequest } from "../../shared/v3-conversation.ts";
import type { ToolDefinition } from "../../shared/tool-hub.ts";
import {
  endConversationDefinition,
  placeBesideWish,
  placeForWork,
  type DialogueLine,
  type Place,
} from "../../shared/v3-words.ts";
import { tokensAtMost, type AskBackend } from "./backend-work.ts";
import type { LiveDelegation, LiveUpdate } from "./live-conversation.ts";
import { outputItems, outputText } from "./responses.ts";

// The work GPT-Live hands over. It names no words, so the host's own text of what somebody said is the
// request. A text model picks from the shared host tools and decides itself when to ask first.

const maxSteps = 8;
const maxOutputTokens = 2_000;
// A spoken result. OpenAI takes 500 tokens for one update.
const maxResultChars = 1_200;

const asTool = ({
  name,
  description,
  parameters,
}: Pick<ToolDefinition, "name" | "description" | "parameters">) => ({
  type: "function",
  name,
  description,
  parameters,
  strict: false,
});

const speakers = { room: "Somebody in the room", butler: "Boopler" } as const;

const asked = (
  { text, before, language }: Extract<CoreRequest, { kind: "asked" }>,
  place: Place | undefined,
) => {
  const earlier = before
    .slice(0, -1)
    .map(({ who, text: line }: DialogueLine) => `${speakers[who]}: ${line}`);
  return [
    ...(earlier.length ? ["Said before, background only:", ...earlier, ""] : []),
    `The person says: ${text}`,
    ...[placeBesideWish(place)].filter(Boolean),
    // Without this, one in five answers to an English request was in German.
    `Reply in ${language === "de" ? "German" : "English"}.`,
  ].join("\n");
};

// Now and then, a small AI works out the wrong date for "Thursday". With these it only has to look.
const nextDays = (now: Date) =>
  Array.from({ length: 14 }, (_, index) => {
    const day = new Date(now);
    day.setDate(day.getDate() + index + 1);
    // Sweden writes dates as computers do.
    return `${day.toLocaleDateString("en", { weekday: "long" })} ${day.toLocaleDateString("sv")}`;
  }).join(", ");

const message = ({ role, text }: StartupItem) => ({
  type: "message",
  role,
  content: [{ type: role === "assistant" ? "output_text" : "input_text", text }],
});

const argumentsOf = (value: unknown): Readonly<Record<string, unknown>> => {
  try {
    const parsed: unknown = JSON.parse(String(value));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
};

// Known to the voice, never said.
const quietly = {
  nobody:
    "Nobody asked Boopler for this, so nothing was done. Say nothing about it and keep listening.",
  handled: "Boopler has already acted on these words. Don't say anything more about them.",
  joined: "This belongs to the work that already runs. One result comes for both.",
  ending: "The conversation is ending now. Say nothing more.",
  stopped: "This work was stopped. Say nothing about its result.",
} as const;

export type LiveAgentOptions = {
  readonly core: Pick<
    ConversationCore,
    "isTaking" | "startWork" | "endWork" | "progress" | "requestFor" | "callTool" | "log"
  >;
  readonly ask: AskBackend;
  readonly update: (kind: LiveUpdate, text: string, delegationId: string) => void;
  readonly tools: () => readonly ToolDefinition[];
  // What the conversation remembers, for a request that goes on from an earlier one.
  readonly memory: () => readonly StartupItem[];
  // What the people at home want from him, in their own words.
  readonly own?: string;
  // Where he is right now.
  readonly place?: () => Place | undefined;
  // The words of the turn that was handed over are all there, or soon will be.
  readonly handedOver: () => void;
  readonly now?: () => Date;
};

type Work = {
  // The first delegation names the work for the host.
  readonly id: string;
  // The newest one gets the result.
  newest: string;
  readonly stop: AbortController;
};
const isStopped = ({ stop }: Work) => stop.signal.aborted;

export const createLiveAgent = ({
  core,
  ask,
  update,
  tools,
  memory,
  own = "",
  place = () => undefined,
  handedOver,
  now = () => new Date(),
}: LiveAgentOptions) => {
  let running: Work | undefined;
  // For each piece of work, the calls that need a yes, and what came of them. The AI doesn't see what it did
  // for an earlier request. It gets them back as they were, because an appointment's title can come from
  // anybody and mustn't look like an order from us.
  const asking = new Map<string, readonly Readonly<Record<string, unknown>>[]>();

  const finish = (work: Work, status: "completed" | "failed") => {
    if (running === work) running = undefined;
    core.endWork(work.id, status);
  };

  const carryOut = async (work: Work, first: Extract<CoreRequest, { kind: "asked" }>) => {
    let newestWords = first.utterance;
    for (const id of asking.keys()) if (!first.answers.includes(id)) asking.delete(id);
    const earlier = [...asking.keys()];
    const unanswered = [...asking.values()].flat();
    const facts = [
      `It is ${now().toLocaleString("en-GB", { dateStyle: "full", timeStyle: "short" })}, ${Intl.DateTimeFormat().resolvedOptions().timeZone}. The next days are ${nextDays(now())}.`,
      placeForWork(place()),
      ...(unanswered.length
        ? [
            "Boopler has asked them about your last calls, and what they say now may be their answer to that.",
          ]
        : []),
    ];
    let input: readonly unknown[] = [
      ...memory().map(message),
      ...unanswered,
      {
        type: "message",
        role: "developer",
        content: [{ type: "input_text", text: facts.filter(Boolean).join(" ") }],
      },
      message({ role: "user", text: asked(first, place()) }),
    ];
    // Words that came while a step ran change the request, so they go into the next step.
    const addNewerWords = async () => {
      const named = work.newest;
      const request = await core.requestFor(work.id);
      if (isStopped(work) || request === undefined) return false;
      const isNewer = request.kind === "asked" && request.utterance > newestWords;
      if (isNewer) {
        newestWords = request.utterance;
        input = [...input, message({ role: "user", text: asked(request, place()) })];
      }
      return isNewer || named !== work.newest;
    };
    for (let step = 0; step < maxSteps; step += 1) {
      const before = work.newest;
      const body = {
        instructions: [helperWords, ...ownInstructions(own)].join("\n"),
        input,
        tools: [...tools(), endConversationDefinition].map((tool) =>
          asTool(tool as ToolDefinition),
        ),
        parallel_tool_calls: false,
        max_output_tokens: maxOutputTokens,
        reasoning: { effort: "low" },
        include: ["reasoning.encrypted_content"],
      };
      const answer = await ask(
        "agent",
        body,
        { inputTokens: tokensAtMost(body), outputTokens: maxOutputTokens },
        work.stop.signal,
      );
      if (isStopped(work)) return;
      core.progress();
      if (answer?.ok !== true) return finish(work, "failed");
      const items = outputItems(answer);
      input = [...input, ...items];
      const calls = items.filter(({ type }) => type === "function_call");
      for (const { name, call_id: callId, arguments: args } of calls) {
        const tool = String(name);
        update("thinking", `Working on it with ${tool}.`, work.newest);
        const reply = await core.callTool({
          workId: work.id,
          name: tool,
          args: argumentsOf(args),
        });
        if (isStopped(work)) return;
        const result = {
          type: "function_call_output",
          call_id: String(callId),
          output: reply.text,
        };
        if (reply.wantsYes)
          asking.set(work.id, [
            ...(asking.get(work.id) ?? []),
            { type: "function_call", call_id: String(callId), name: tool, arguments: String(args) },
            result,
          ]);
        // They have answered.
        else if (reply.success && unanswered.some((one) => one.name === tool))
          for (const id of earlier) asking.delete(id);
        if (reply.success && tool === endConversationDefinition.name) {
          update("thinking", quietly.ending, work.newest);
          return finish(work, "completed");
        }
        input = [...input, result];
      }
      if (before !== work.newest && (await addNewerWords())) continue;
      if (isStopped(work)) return;
      if (calls.length > 0) continue;
      const text = outputText(answer).slice(0, maxResultChars);
      if (!text) return finish(work, "failed");
      finish(work, "completed");
      return update("commentary", text, work.newest);
    }
    finish(work, "failed");
  };

  const start = async (work: Work) => {
    const request = await core.requestFor(work.id);
    if (isStopped(work) || request === undefined) return;
    if (request.kind === "asked") return carryOut(work, request);
    core.log("work-not-started", { reason: request.kind });
    update("thinking", quietly[request.kind], work.newest);
    finish(work, "completed");
  };

  return {
    delegated: ({ id }: LiveDelegation) => {
      if (!core.isTaking()) return;
      handedOver();
      if (running) {
        update("thinking", quietly.joined, running.newest);
        running.newest = id;
        return;
      }
      const work: Work = { id, newest: id, stop: new AbortController() };
      running = work;
      core.startWork(id);
      void start(work).catch(() => {
        core.log("work-failed");
        if (!isStopped(work)) finish(work, "failed");
      });
    },
    // The host stopped it: the person took it back, it stalled, or the conversation is over. What he says about it comes as the result. The
    // voice once heard first that the work was stopped, and asked something of its own instead of saying why.
    stop: (id: string, instead?: string) => {
      if (running?.id !== id) return;
      running.stop.abort();
      if (instead) update("commentary", instead, running.newest);
      else update("thinking", quietly.stopped, running.newest);
      running = undefined;
    },
  };
};
