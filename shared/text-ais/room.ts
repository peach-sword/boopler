import type { AskOnce, OneRequest } from "./ask-once.ts";

// A local AI only has room for so many words, and once something doesn't fit, every further question fails. His instructions with all tools
// take up to 5,000 tokens, the names of 400 things at home up to 4,500, and one long web page has 10,000. So a result only gets what's left,
// and the older ones make room for the newest.

/** For the answer, and for the signs between two messages. */
const spareTokens = 2_000;
/** German names have the shortest tokens, with 2.8 letters. Everything else has more than three. */
const lettersOfOneToken = 3;
/** In letters. For a whole page with the news, a Ryzen AI 9 Linux laptop needs 23 seconds, and 9 for this. */
const most = { ofOne: 12_000, ofAll: 20_000 } as const;
/** The beginning of an old one stays, so the AI still knows what it was about. */
const least = 300;

/** Everything else that the AI has to read. */
const restOf = ({ instructions, messages, tools }: OneRequest) =>
  messages.reduce(
    (sum, message) => sum + (message.role === "tool" ? 0 : message.text.length),
    instructions.length + JSON.stringify(tools).length,
  );

const cut = (text: string, room: number) =>
  text.length <= room ? text : `${text.slice(0, room)} … (There was more, but it doesn't fit.)`;

/** For every AI that hasn't got room for several long pages. */
export const withRoom =
  (askOnce: AskOnce, contextTokens: number): AskOnce =>
  (request) => {
    const all = (contextTokens - spareTokens) * lettersOfOneToken;
    let left = Math.min(most.ofAll, all - restOf(request));
    const messages = request.messages
      .toReversed()
      .map((message) => {
        if (message.role !== "tool") return message;
        const room = Math.max(least, Math.min(most.ofOne, left));
        left -= Math.min(room, message.result.length);
        return { ...message, result: cut(message.result, room) };
      })
      .toReversed();
    return askOnce({ ...request, messages });
  };
