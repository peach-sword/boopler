// What Boopler remembers of one button's conversations: what was said in the latest one, in order,
// and short extracts of older ones. These are tentative notes: a part can be misheard, incomplete or
// said to somebody else. Pure functions over plain data; files.ts keeps it on disk and
// conversations.ts connects it to open conversations.
export const memoryVersion = 2;

export const memoryLimits = {
  // UTF-8 bytes of remembered text, without the JSON around it.
  latestBytes: 48 * 1024,
  olderBytes: 8 * 1024,
  // One part always fits into the latest conversation.
  partBytes: { user: 16 * 1024, assistant: 24 * 1024, tool: 300 },
  parts: 600,
  noteBytes: 240,
  notes: 128,
  // The whole file, with escapes and layout.
  fileBytes: 256 * 1024,
} as const;

// Who said it: the person, Boopler, or the tool host that confirmed an action.
export const noteSources = ["user", "assistant", "tool"] as const;
export type NoteSource = (typeof noteSources)[number];

// One stretch of speech as the provider reported it, or one confirmed action in plain words. Never a
// request that could run again.
export type Part = {
  // When it began. It also names the part within its conversation.
  readonly at: string;
  readonly source: NoteSource;
  readonly text: string;
  // Somebody talked over this answer, so its end may never have been heard.
  readonly interrupted?: true;
};

// A passage of a part.
export type Note = Part;

export type LatestConversation = {
  readonly id: string;
  readonly startedAt: string;
  // True once its oldest parts moved into the older summary, or a long text was cut.
  readonly shortened: boolean;
  readonly parts: readonly Part[];
};

export type OlderSummary = {
  readonly notes: readonly Note[];
  // True once notes were dropped to stay within the limit.
  readonly shortened: boolean;
};

export type MemoryRecord = {
  readonly version: typeof memoryVersion;
  readonly latest: LatestConversation;
  readonly older: OlderSummary;
};

const encoder = new TextEncoder();
export const utf8Bytes = (text: string) => encoder.encode(text).byteLength;

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

const textBytes = (parts: readonly Part[]) => sum(parts.map(({ text }) => utf8Bytes(text)));
export const latestBytes = textBytes;
export const olderBytes = textBytes;

const cutMark = " …";

export const clip = (text: string, maxBytes: number) => {
  if (utf8Bytes(text) <= maxBytes) return text;
  const room = maxBytes - utf8Bytes(cutMark);
  const bytes = encoder.encode(text).subarray(0, room);
  const whole = new TextDecoder().decode(bytes, { stream: true });
  return `${whole.trimEnd()}${cutMark}`;
};

// An OpenAI key or a pairing token that ended up in a text, such as one read from a document.
const secretShapes = /\bsk-[A-Za-z0-9_-]{16,}|\b[0-9a-f]{64}\b/gi;

const clean = (text: string) =>
  text
    .toWellFormed()
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ")
    .replace(secretShapes, "[removed]")
    .trim();

const sentencesOf = (text: string) =>
  [...new Intl.Segmenter("de", { granularity: "sentence" }).segment(text)]
    .map(({ segment }) => segment.trim())
    .filter(Boolean);

const wordCount = (text: string) => text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0;

const word = (words: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])(?:${words})(?![\\p{L}\\p{N}])`, "iu");
// Words that mark something about the person, in German and English.
const ownThing = word("my|mine|our|ours|mein\\p{L}*|unser\\p{L}*");
const ownStatement = word(
  "I|I'm|we|we're|ich|wir|remember|prefer|favou?rite|allergic|always|never|called|" +
    "merk\\p{L}*|bevorzug\\p{L}*|lieblings\\p{L}*|lieber|allergisch\\p{L}*|immer|nie|hei(?:ss|ß)\\p{L}*",
);
const question = /[?？]["'»“”)]*$/u;
const figure = /\p{N}/u;

// A sentence of the person's that says something lasting: about them, or with a number, such as a
// time. A plain question isn't one.
const isFact = (sentence: string) =>
  ownThing.test(sentence) ||
  (!question.test(sentence) && (ownStatement.test(sentence) || figure.test(sentence)));

const factsPerPart = 3;
const topicWords = 3;

const userNotes = (text: string) => {
  const sentences = sentencesOf(text);
  const facts = sentences.filter(isFact).slice(0, factsPerPart);
  return facts.length
    ? facts
    : sentences.filter((each) => wordCount(each) >= topicWords).slice(0, 1);
};

// The sentences from one on, as many as fit into a note.
const passageFrom = (sentences: readonly string[], from: number) => {
  let text = sentences[from] ?? "";
  let to = from + 1;
  for (; to < sentences.length; to += 1) {
    const longer = `${text} ${sentences[to]}`;
    if (utf8Bytes(longer) > memoryLimits.noteBytes) break;
    text = longer;
  }
  return { text, to };
};

// How the answer begins, after fillers such as "Sure.". When its first number, such as a time,
// comes too late for that, the passage starts there instead.
const answerNote = (text: string) => {
  const sentences = sentencesOf(text);
  const start = sentences.findIndex((each) => figure.test(each) || wordCount(each) > topicWords);
  const opening = passageFrom(sentences, Math.max(start, 0));
  const number = sentences.findIndex((each) => figure.test(each));
  return number < opening.to ? opening.text : passageFrom(sentences, number).text;
};

const passagesOf = ({ source, text }: Part): readonly string[] =>
  source === "user" ? userNotes(text) : [source === "assistant" ? answerNote(text) : text];

// Local extracts of one part, word for word, each with its time and who said it. No model writes
// them, so both routes keep the same and nothing is made up.
export const condense = (part: Part): readonly Note[] =>
  passagesOf(part).map((text) => ({ ...part, text: clip(text, memoryLimits.noteBytes) }));

// What stays longest: what the person said about themselves and what was really done. What Boopler
// said comes last, because it can be looked up again.
const weight = ({ source, text }: Note) =>
  source === "tool" || (source === "user" && isFact(text)) ? 2 : source === "user" ? 1 : 0;

// Said twice, a note stays once, with its latest time.
const withoutRepeats = (notes: readonly Note[]) => {
  const keyOf = ({ source, text }: Note) => `${source} ${text.toLowerCase()}`;
  const last = new Map(notes.map((note, index) => [keyOf(note), index]));
  return notes.filter((note, index) => last.get(keyOf(note)) === index);
};

const fitNotes = (notes: readonly Note[]) => {
  const byWorth = notes
    .map((note, index) => ({ note, index }))
    .toSorted((a, b) => weight(b.note) - weight(a.note) || b.index - a.index);
  let bytes = 0;
  const chosen = new Set<number>();
  for (const { note, index } of byWorth) {
    bytes += utf8Bytes(note.text);
    if (bytes > memoryLimits.olderBytes || chosen.size >= memoryLimits.notes) break;
    chosen.add(index);
  }
  return notes.filter((_, index) => chosen.has(index));
};

const foldInto = (older: OlderSummary, parts: readonly Part[]): OlderSummary => {
  if (!parts.length) return older;
  const all = withoutRepeats([...older.notes, ...parts.flatMap(condense)]);
  const notes = fitNotes(all);
  return { notes, shortened: older.shortened || notes.length < all.length };
};

// How many of the oldest parts must go so that the rest fits. The newest always stays.
const overflow = (parts: readonly Part[]) => {
  let bytes = latestBytes(parts);
  let from = 0;
  while (
    from < parts.length - 1 &&
    (bytes > memoryLimits.latestBytes || parts.length - from > memoryLimits.parts)
  ) {
    bytes -= utf8Bytes(parts[from]!.text);
    from += 1;
  }
  return from;
};

// The record with as many of the newest parts as fit. The rest is condensed into the older summary.
export const fitRecord = (
  { parts, shortened, ...conversation }: LatestConversation,
  older: OlderSummary,
): MemoryRecord => {
  const from = overflow(parts);
  return {
    version: memoryVersion,
    latest: { ...conversation, shortened: shortened || from > 0, parts: parts.slice(from) },
    older: foldInto(older, parts.slice(0, from)),
  };
};

const noOlder: OlderSummary = { notes: [], shortened: false };

// Adds one part where it belongs by its time, because the words that cut an answer off can be
// reported before that answer. The first part of a new conversation moves the previous conversation
// into the older summary; a conversation without any changes nothing.
export const addPart = (
  record: MemoryRecord | undefined,
  { id, startedAt }: Pick<LatestConversation, "id" | "startedAt">,
  { at, source, text, interrupted }: Part,
): MemoryRecord | undefined => {
  const said = clean(text);
  if (!said) return record;
  const part: Part = {
    at,
    source,
    text: clip(said, memoryLimits.partBytes[source]),
    ...(interrupted ? { interrupted } : {}),
  };
  const same = record?.latest.id === id;
  const before = same ? record.latest.parts : [];
  const place = before.findLastIndex((each) => each.at <= at) + 1;
  const older = same ? record.older : record && foldInto(record.older, record.latest.parts);
  return fitRecord(
    {
      id,
      startedAt,
      shortened: (same && record.latest.shortened) || part.text !== said,
      parts: before.toSpliced(place, 0, part),
    },
    older ?? noOlder,
  );
};

// Marks an answer of this conversation that was saved before somebody talked over it. Undefined when
// it isn't there any more.
export const interruptPart = (
  record: MemoryRecord | undefined,
  conversationId: string,
  at: string,
): MemoryRecord | undefined => {
  if (record?.latest.id !== conversationId) return undefined;
  const isIt = (part: Part) => part.source === "assistant" && part.at === at;
  const { latest, older } = record;
  if (![...latest.parts, ...older.notes].some(isIt)) return undefined;
  const mark = (part: Part): Part => (isIt(part) ? { ...part, interrupted: true } : part);
  return {
    ...record,
    latest: { ...latest, parts: latest.parts.map(mark) },
    older: { ...older, notes: older.notes.map(mark) },
  };
};

// Everything that was said from one moment on, until now or until another one.
export type Stretch = { readonly from: string; readonly to?: string | undefined };

// What's left without this stretch. Each part and each note has its time, so nothing else has to go.
// Undefined when nothing is left.
export const leaveOut = (
  { latest, older, version }: MemoryRecord,
  { from, to }: Stretch,
): MemoryRecord | undefined => {
  const stays = ({ at }: Part) => at < from || (to !== undefined && at > to);
  const parts = latest.parts.filter(stays);
  const notes = older.notes.filter(stays);
  if (parts.length > 0)
    return { version, latest: { ...latest, parts }, older: { ...older, notes } };
  // A record always has a latest conversation, so the last note that's left takes its place.
  const last = notes.at(-1);
  return (
    last && {
      version,
      latest: { id: latest.id, startedAt: last.at, shortened: true, parts: [last] },
      older: { ...older, notes: notes.slice(0, -1) },
    }
  );
};

export const hasOnly = (
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
) =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  required.every((name) => Object.hasOwn(value, name)) &&
  Object.keys(value).every((name) => required.includes(name) || optional.includes(name));

export const isText = (value: unknown, maxBytes: number): value is string =>
  typeof value === "string" && value.trim() !== "" && utf8Bytes(value) <= maxBytes;

export const isTimestamp = (value: unknown): value is string =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
  !Number.isNaN(Date.parse(value));

const isPart = (value: unknown, maxBytes?: number): value is Part => {
  if (!hasOnly(value, ["at", "source", "text"], ["interrupted"])) return false;
  const { at, source, text, interrupted } = value as Record<string, unknown>;
  const speaker = noteSources.find((each) => each === source);
  return (
    speaker !== undefined &&
    isTimestamp(at) &&
    isText(text, maxBytes ?? memoryLimits.partBytes[speaker]) &&
    (interrupted === undefined || (interrupted === true && speaker === "assistant"))
  );
};

export const isConversationName = ({ id, startedAt, shortened }: Record<string, unknown>) =>
  typeof id === "string" &&
  /^[0-9a-f-]{36}$/.test(id) &&
  isTimestamp(startedAt) &&
  typeof shortened === "boolean";

const isLatest = (value: unknown): value is LatestConversation => {
  if (!hasOnly(value, ["id", "startedAt", "shortened", "parts"])) return false;
  const { parts, ...name } = value as Record<string, unknown>;
  return (
    isConversationName(name) &&
    Array.isArray(parts) &&
    parts.length > 0 &&
    parts.length <= memoryLimits.parts &&
    parts.every((part) => isPart(part)) &&
    latestBytes(parts) <= memoryLimits.latestBytes
  );
};

export const isOlder = (value: unknown): value is OlderSummary => {
  if (!hasOnly(value, ["notes", "shortened"])) return false;
  const { notes, shortened } = value as Record<string, unknown>;
  return (
    typeof shortened === "boolean" &&
    Array.isArray(notes) &&
    notes.length <= memoryLimits.notes &&
    notes.every((note) => isPart(note, memoryLimits.noteBytes)) &&
    olderBytes(notes) <= memoryLimits.olderBytes
  );
};

// Only exactly what this version writes. Anything else, such as a newer version's record, is
// refused as a whole.
export const isMemoryRecord = (value: unknown): value is MemoryRecord => {
  if (!hasOnly(value, ["version", "latest", "older"])) return false;
  const { version, latest, older } = value as Record<string, unknown>;
  return version === memoryVersion && isLatest(latest) && isOlder(older);
};
