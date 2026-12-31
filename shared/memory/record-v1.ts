import {
  fitRecord,
  hasOnly,
  isConversationName,
  isOlder,
  isText,
  isTimestamp,
  type LatestConversation,
  type MemoryRecord,
  type OlderSummary,
  type Part,
} from "./record.ts";

// The first version kept only pairs of a question and its whole answer. A saved one is still read,
// and the next save writes it in today's form.
type Exchange = {
  readonly at: string;
  readonly user: string;
  readonly assistant: string;
  readonly outcomes?: readonly string[];
};
type FirstRecord = {
  readonly version: 1;
  readonly latest: Omit<LatestConversation, "parts"> & { readonly exchanges: readonly Exchange[] };
  readonly older: OlderSummary;
};

const limits = {
  latestBytes: 48 * 1024,
  userBytes: 16 * 1024,
  assistantBytes: 24 * 1024,
  outcomeBytes: 300,
  outcomes: 8,
  exchanges: 400,
};

const isExchange = (value: unknown): value is Exchange => {
  if (!hasOnly(value, ["at", "user", "assistant"], ["outcomes"])) return false;
  const { at, user, assistant, outcomes } = value as Record<string, unknown>;
  return (
    isTimestamp(at) &&
    isText(user, limits.userBytes) &&
    isText(assistant, limits.assistantBytes) &&
    (outcomes === undefined ||
      (Array.isArray(outcomes) &&
        outcomes.length > 0 &&
        outcomes.length <= limits.outcomes &&
        outcomes.every((each) => isText(each, limits.outcomeBytes))))
  );
};

const partsOf = ({ at, user, assistant, outcomes = [] }: Exchange): readonly Part[] => [
  { at, source: "user", text: user },
  { at, source: "assistant", text: assistant },
  ...outcomes.map((text) => ({ at, source: "tool" as const, text })),
];

const isFirstRecord = (value: unknown): value is FirstRecord => {
  if (!hasOnly(value, ["version", "latest", "older"])) return false;
  const { version, latest, older } = value as Record<string, unknown>;
  if (version !== 1 || !isOlder(older)) return false;
  if (!hasOnly(latest, ["id", "startedAt", "shortened", "exchanges"])) return false;
  const { exchanges, ...name } = latest as Record<string, unknown>;
  return (
    isConversationName(name) &&
    Array.isArray(exchanges) &&
    exchanges.length > 0 &&
    exchanges.length <= limits.exchanges &&
    exchanges.every(isExchange) &&
    Buffer.byteLength(
      exchanges.flatMap((each) => partsOf(each).map(({ text }) => text)).join(""),
    ) <= limits.latestBytes
  );
};

export const fromFirstVersion = (value: unknown): MemoryRecord | undefined => {
  if (!isFirstRecord(value)) return undefined;
  const { exchanges, ...conversation } = value.latest;
  return fitRecord({ ...conversation, parts: exchanges.flatMap(partsOf) }, value.older);
};
