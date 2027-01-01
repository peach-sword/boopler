import type { ToolAnswer, ToolDefinition, ToolHub } from "../tool-hub.ts";
import type { Connections, Tool } from "./connections.ts";
import type { LastAsked } from "./service.ts";
import type { Connection } from "./types.ts";

const definitionOf = (
  { name, description, forSmall, inShort, parameters, mayChange }: Tool,
  server: string,
): ToolDefinition => ({
  name,
  server,
  ...(inShort ? { inShort } : {}),
  description,
  parameters,
  ...(forSmall ? { forSmall } : {}),
  source: "mcp",
  effect: mayChange ? "write" : "read",
  risk: mayChange ? "write" : "read",
});

// Many services answer in JSON. As it is, the AI doesn't get it in a second pair of quotation marks.
const valueOf = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

// After that, nobody answers a question any more.
const questionStaysMs = 60_000;

/**
 * Everything he can do on this computer, and at the services that somebody has connected. What changes on
 * the page counts right away, also in the middle of a conversation. `whyNot` says in words for the AI why it may
 * get nothing from a service yet. It's asked before each call, so the order in which somebody has clicked doesn't matter.
 */
export const withConnections = (
  hub: ToolHub,
  connections: Connections,
  whyNot: (connection: Connection) => string | undefined = () => undefined,
): ToolHub => ({
  ...hub,
  knowsTool: (name) => connections.connectionOf(name) !== undefined || hub.knowsTool(name),
  definitions: (account, boopler) => [
    ...hub.definitions(account, boopler).filter(({ name }) => !connections.connectionOf(name)),
    ...connections
      .tools(boopler)
      .map((tool) => definitionOf(tool, connections.connectionOf(tool.name)!.name)),
  ],
  openConversation: (identity) => {
    const conversation = hub.openConversation(identity);
    // There may be a new lamp since the last time. Nobody has to wait for this.
    void connections.look();
    let changing: Promise<unknown> = Promise.resolve();
    // What needs a yes from the person, in which pieces of work he asked, and what else he let them choose. Each
    // question belongs to the tool that asked it.
    const questions = new Map<
      string,
      { readonly works: Set<string | undefined>; readonly choices: readonly string[] }
    >();
    // What he has asked last for each connection.
    const last = new Map<
      string,
      {
        readonly questions: readonly string[];
        readonly work: string | undefined;
        readonly at: number;
      }
    >();
    return {
      ...conversation,
      call: async (request, signal): Promise<ToolAnswer> => {
        const { name, args, work, answers, heard, words, isPress } = request;
        const connection = connections.connectionOf(name);
        if (!connection) return conversation.call(request, signal);
        const why = whyNot(connection);
        if (why) return { kind: "blocked", speak: why };
        const keyOf = (question: string) => JSON.stringify([connection.id, name, question]);
        // Every piece of work begins with new words from a person. So within the same one, nobody can have
        // said yes, and the AI can't say it either. The voice also knows which question they have heard. An
        // older one doesn't tell either of them.
        const isAnswerTo = (asking: string | undefined) =>
          answers && asking ? answers.includes(asking) : work === undefined || asking !== work;
        const hasYes = (question: string) => {
          const its = questions.get(keyOf(question));
          if (!its || ![...its.works].some(isAnswerTo)) return false;
          // One answer is enough for everything that they could choose.
          for (const choice of its.choices) questions.delete(choice);
          return true;
        };
        const lastAsked: LastAsked = () => {
          const its = last.get(connection.id);
          if (!its || Date.now() - its.at > questionStaysMs) return undefined;
          const isNow = work !== undefined && its.work === work;
          const state = isNow ? "just asked" : isAnswerTo(its.work) ? "answered" : "not answered";
          return {
            questions: its.questions,
            state,
            heard: heard?.get(its.work ?? "") ?? "",
            end: () => void last.delete(connection.id),
          };
        };
        const run = async (): Promise<ToolAnswer> => {
          const {
            isDone,
            text,
            questions: asked,
          } = await connections.call(name, args, {
            boopler: identity.deviceId,
            signal,
            hasYes,
            talk: conversation,
            lastAsked,
            ...(words ? { words } : {}),
            ...(isPress ? { isPress } : {}),
          });
          // An answer can come with a second try. So it still counts when he asked before.
          const choices = [
            ...new Set(
              asked?.map(keyOf).flatMap((one) => [one, ...(questions.get(one)?.choices ?? [])]),
            ),
          ];
          if (asked) last.set(connection.id, { questions: asked, work, at: Date.now() });
          for (const choice of choices)
            questions.set(choice, {
              works: new Set([...(questions.get(choice)?.works ?? []), work]),
              choices,
            });
          return isDone
            ? {
                kind: "done",
                results: [valueOf(text)],
                speak: text,
                ...(asked ? { wantsYes: true } : {}),
              }
            : { kind: "blocked", speak: text, wantsYes: asked !== undefined };
        };
        const all = connections.tools(identity.deviceId);
        if (all.some((tool) => tool.name === name && !tool.mayChange)) return run();
        // Two changes may be about the same lamp, so they wait for each other.
        const mine = changing.then(run);
        changing = mine;
        return mine;
      },
    };
  },
});
