import { openQuestions, theirAnswerToReading } from "../may-read.ts";
import { inEachTalk, type Ability, type Answer } from "../service.ts";
import { GoogleError, WantsYes, type Ask, type Skills } from "./google.ts";

// https://developers.google.com/workspace/gmail/api/reference/mcp
type Message = {
  readonly id: string;
  readonly sender?: string;
  readonly toRecipients?: readonly string[];
  readonly addressDisplayNames?: readonly {
    readonly emailAddress?: string;
    readonly displayName?: string;
  }[];
  readonly subject?: string;
  readonly snippet?: string;
  readonly date?: string;
  readonly labelIds?: readonly string[];
  readonly plaintextBody?: string;
  readonly attachments?: readonly { readonly filename?: string }[];
};
type Thread = { readonly messageCount?: number; readonly messages?: readonly Message[] };

const mostFound = 10;
const longestText = 8_000;

const abilities: readonly Ability[] = [
  {
    name: "find_emails",
    does: "Finds the user's newest conversations by email that fit, up to 10. For each it shows the last email that somebody else wrote: from whom, when, and how it begins. He can only read emails, and send none",
    mayChange: false,
    schema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "As in Gmail's own search, such as is:unread, from:anna, subject:invoice, newer_than:7d or plain words. Without it, the newest ones",
        },
        theirAnswer: theirAnswerToReading,
      },
      required: [],
    },
  },
  {
    name: "read_email",
    does: "Reads one of the user's emails",
    mayChange: false,
    schema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Its id from an earlier result" },
        theirAnswer: theirAnswerToReading,
      },
      required: ["id"],
    },
  },
];

const whenOf = (time: string) => {
  const date = new Date(time);
  return {
    // Sweden writes dates as computers do.
    date: date.toLocaleString("sv").replace(" ", "T").slice(0, 16),
    weekday: date.toLocaleDateString("en", { weekday: "long" }),
  };
};
const named = ({ addressDisplayNames = [] }: Message, address: string) => {
  const its = addressDisplayNames.find(({ emailAddress }) => emailAddress === address);
  return its?.displayName ? `${its.displayName} <${address}>` : address;
};
const about = (message: Message) => ({
  id: message.id,
  ...(message.sender ? { from: named(message, message.sender) } : {}),
  subject: message.subject,
  ...(message.date ? whenOf(message.date) : {}),
});

const said = (words: string, isError = false): Answer => ({
  content: [{ type: "text", text: words }],
  isError,
});

/** Somebody's emails, only to read. He doesn't even have the permission to send any. */
export const gmail = (ask: Ask): Skills => {
  type Options = NonNullable<Parameters<Ask>[2]>;
  const readingIn = inEachTalk(openQuestions);
  const find = async (query: unknown, options: Options) => {
    const { threads = [] } = await ask(
      "search_threads",
      { pageSize: mostFound, ...(query ? { query: String(query) } : {}) },
      options,
    );
    const emails = (threads as readonly Thread[]).flatMap(({ messages = [], messageCount = 1 }) => {
      const last =
        messages.findLast(({ labelIds }) => !labelIds?.includes("SENT")) ?? messages.at(-1);
      return last
        ? [
            {
              ...about(last),
              begins: last.snippet ?? "",
              isUnread: messages.some(({ labelIds }) => labelIds?.includes("UNREAD")),
              ...(messageCount > 1 ? { emailsInThisConversation: messageCount } : {}),
            },
          ]
        : [];
    });
    return {
      // People often say it in other words than the email does.
      ...(emails.length || !query
        ? {}
        : {
            hint: "Try other words or another language, or look at the newest ones without a query.",
          }),
      emails,
    };
  };
  const read = async (id: unknown, options: Options) => {
    if (typeof id !== "string" || !id) throw new GoogleError("Which email is meant is missing.");
    const message = (await ask("get_message", { messageId: id }, options)) as Message;
    const text = (message.plaintextBody ?? "")
      .replace(/[^\S\n]+/g, " ")
      .replace(/ ?\n ?/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    const files = (message.attachments ?? []).flatMap(({ filename }) => filename || []);
    return {
      ...about(message),
      to: message.toRecipients?.map((one) => named(message, one)).join(", "),
      text: text.slice(0, longestText),
      ...(text.length > longestText ? { isLonger: true } : {}),
      ...(files.length ? { files } : {}),
    };
  };
  return {
    abilities,
    call: async (name, args, signal, hasYes = () => false, talk) => {
      const reading = readingIn(talk);
      const isSearch = name === "find_emails";
      const its = JSON.stringify([name, isSearch ? (args.query ?? "") : args.id]);
      const options = { signal, ...reading.replyTo(its, args.theirAnswer, hasYes) };
      if (args.theirAnswer === "no") return said("They said no, so you can't see those.");
      try {
        const result = isSearch ? await find(args.query, options) : await read(args.id, options);
        return said(JSON.stringify(result));
      } catch (error) {
        if (error instanceof WantsYes)
          return reading.ask(its, error, {
            what: isSearch
              ? { "this once": "search your emails", "from now on": "search all of your emails" }
              : { "this once": "open this email", "from now on": "open all of your emails" },
          });
        if (!(error instanceof GoogleError)) throw error;
        return said(error.message, true);
      }
    },
    look: () => ask("list_labels", {}),
  };
};
