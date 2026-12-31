export type Transcript =
  | { readonly state: "text"; readonly text: string; readonly language?: string }
  | { readonly state: "missing"; readonly reason: string }
  | { readonly state: "failed"; readonly code: string };

export type ToolUse = {
  readonly name: string;
  readonly callId: string;
  readonly outcome: string;
};

export type TurnError = { readonly stage: string; readonly code: string };

export type TurnWords = {
  readonly question: Transcript;
  readonly answer: Transcript;
  readonly tools: readonly ToolUse[];
  readonly error?: TurnError;
};

export type TurnRecord = TurnWords & {
  readonly turn: number;
  // Only a streamed turn: the connection and wire turn ID its lines in the normal log carry.
  readonly stream?: { readonly connectionId: string; readonly turnId: number };
  readonly status: number;
  readonly code: string;
};

export type TurnObserver = (record: TurnRecord) => void | Promise<void>;

export const lastTurnWaitMs = 10_000;

export const createPendingWork = () => {
  const pending = new Set<Promise<unknown>>();
  const track = <T>(work: Promise<T>) => {
    pending.add(work);
    const forget = () => {
      pending.delete(work);
    };
    work.then(forget, forget);
    return work;
  };
  const settled = async () => {
    while (pending.size > 0) await Promise.allSettled(pending);
  };
  const drained = async (limitMs: number) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      settled(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, limitMs);
      }),
    ]);
    clearTimeout(timer);
  };
  return { track, drained };
};

export const maxWordsChars = 4_000;

const codePattern = /^[A-Za-z0-9_.:-]{1,64}$/;

export const safeCode = (value: unknown, fallback = "unrecognized") =>
  typeof value === "string" && codePattern.test(value) ? value : fallback;

export const missing = (reason: string): Transcript => ({ state: "missing", reason });

export const failed = (code: unknown): Transcript => ({ state: "failed", code: safeCode(code) });

export const heard = (text: string, emptyReason: string, language?: string): Transcript => {
  const trimmed = text.trim().slice(0, maxWordsChars);
  if (trimmed.length === 0) return missing(emptyReason);
  return language === undefined
    ? { state: "text", text: trimmed }
    : { state: "text", text: trimmed, language };
};

export const unheard = (reason: string, error?: TurnError): TurnWords => ({
  question: missing(reason),
  answer: missing(reason),
  tools: [],
  ...(error === undefined ? {} : { error }),
});

type Item = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is Item =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const toolUseOf = (item: unknown): ToolUse | undefined => {
  if (!isRecord(item) || typeof item.type !== "string") return undefined;
  if (item.type === "function_call")
    return {
      name: safeCode(item.name, "unnamed"),
      callId: safeCode(item.call_id ?? item.id, "none"),
      outcome: "not-run",
    };
  if (!item.type.endsWith("_call")) return undefined;
  const status = item.error === undefined || item.error === null ? item.status : "failed";
  return {
    name: safeCode(item.type === "mcp_call" ? item.name : item.type, "unnamed"),
    callId: safeCode(item.id ?? item.call_id, "none"),
    outcome: safeCode(status, "unknown"),
  };
};

export const createToolLog = () => {
  const uses = new Map<string, ToolUse>();
  const add = (item: unknown) => {
    const use = toolUseOf(item);
    if (use) uses.set(`${use.name}/${use.callId}`, use);
  };
  const see = (event: Item) => {
    if (event.type === "response.function_call_arguments.done")
      add({ type: "function_call", name: event.name, call_id: event.call_id });
    if (event.type === "response.output_item.done") add(event.item);
    const response = isRecord(event.response) ? event.response : undefined;
    if (response && Array.isArray(response.output)) response.output.forEach(add);
  };
  const ran = (name: string, callId: string, outcome: string) =>
    uses.set(`${name}/${callId}`, { name, callId, outcome });
  return { see, ran, tools: (): readonly ToolUse[] => [...uses.values()] };
};
