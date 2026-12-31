import {
  createToolLog,
  failed,
  heard,
  maxWordsChars,
  missing,
  type Transcript,
  type TurnError,
  type TurnWords,
} from "../../shared/turn-words.ts";

type Event = Readonly<Record<string, unknown>>;

const questionEvents = "conversation.item.input_audio_transcription.";

const isRecord = (value: unknown): value is Event =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const isQuestionEvent = (event: Event) =>
  typeof event.type === "string" && event.type.startsWith(questionEvents);

// The end of a question's transcription, which carries its usage.
export const isQuestionReport = (event: Event) =>
  event.type === `${questionEvents}completed` || event.type === `${questionEvents}failed`;

export type Unsettled = {
  readonly question: string;
  readonly answer: string;
  readonly partialAnswer: boolean;
};

export const createRealtimeWords = () => {
  const tools = createToolLog();
  // One text for each committed part of the question, by its item.
  const parts = new Map<string, Transcript>();
  let answerDeltas = "";
  // One text for each spoken item, so a repeated event adds nothing and a turn that speaks
  // before and after a tool keeps both.
  const answersDone = new Map<string, string>();
  const done = (event: Event, text: string) =>
    answersDone.set(`${String(event.response_id)}/${String(event.item_id)}`, text);

  const see = (event: Event) => {
    tools.see(event);
    const { type } = event;
    if (type === `${questionEvents}completed`)
      parts.set(
        String(event.item_id),
        heard(typeof event.transcript === "string" ? event.transcript : "", "empty-transcript"),
      );
    else if (type === `${questionEvents}failed`) {
      const error = isRecord(event.error) ? event.error : {};
      parts.set(String(event.item_id), failed(error.code ?? error.type));
    } else if (
      (type === "response.output_audio_transcript.delta" ||
        type === "response.output_text.delta") &&
      typeof event.delta === "string" &&
      answerDeltas.length < maxWordsChars
    )
      answerDeltas += event.delta;
    else if (
      type === "response.output_audio_transcript.done" &&
      typeof event.transcript === "string"
    )
      done(event, event.transcript);
    else if (type === "response.output_text.done" && typeof event.text === "string")
      done(event, event.text);
  };

  const answer = (unsettled: Unsettled): Transcript => {
    if (answersDone.size > 0) return heard([...answersDone.values()].join(" "), "empty-transcript");
    if (unsettled.partialAnswer && answerDeltas.length > 0)
      return heard(answerDeltas, "empty-transcript");
    return missing(unsettled.answer);
  };

  // A question committed in parts is known only once every part is.
  const question = (unsettled: Unsettled, items: readonly string[]): Transcript => {
    const lost = missing(unsettled.question);
    if (items.length === 0) return [...parts.values()].at(-1) ?? lost;
    const asked = items.map((item) => parts.get(item) ?? lost);
    const unknown =
      asked.find(({ state }) => state === "failed") ?? asked.find((part) => part === lost);
    return (
      unknown ??
      heard(
        asked.flatMap((part) => (part.state === "text" ? [part.text] : [])).join(" "),
        "empty-transcript",
      )
    );
  };

  return {
    see,
    ran: tools.ran,
    heardQuestion: () => parts.size > 0,
    // items: the question's committed parts, in order, when it may have more than one.
    words: (unsettled: Unsettled, error?: TurnError, items: readonly string[] = []): TurnWords => ({
      question: question(unsettled, items),
      answer: answer(unsettled),
      tools: tools.tools(),
      ...(error === undefined ? {} : { error }),
    }),
  };
};
