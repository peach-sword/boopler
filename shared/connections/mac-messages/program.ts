import { theirAnswer, theirAnswerWhenFree } from "../calendar.ts";
import { isFree, type HowCareful, type ReadHowCareful } from "../how-careful.ts";
import { findProgram, openProgram, type Access, type Program } from "../mac-program/run.ts";
import { inEachTalk, type Ability, type Answer, type OpenService, type Talk } from "../service.ts";
import { SignInError } from "../sign-in.ts";
import { peopleNamed, waysTo, type Person, type Way } from "./people.ts";

export const messagesProgram = "Boopler Messages";
export const messagesAt = "mac:messages";

/** How to start the program for Messages. There's none on Linux. */
export const findMessages = () => findProgram(messagesProgram, import.meta.dir);

type Reply = {
  readonly access?: Access;
  readonly people?: readonly Person[];
  readonly region?: string;
  readonly chats?: readonly string[];
  readonly sent?: "chat" | "sms" | "imessage" | "signed-out" | "unsure";
  readonly problem?: string;
};
/** Somebody who can get the message, with a short id for the AI. */
type Receiver = { readonly id: string; readonly name: string } & Way;

// With more, nobody could keep them apart when he reads them out.
const mostChoices = 5;
const abilitiesFor = (level: HowCareful): readonly Ability[] => {
  const free = isFree(level, "messages");
  return [
    {
      name: "send_message",
      does: free
        ? "Sends a message to somebody from the user's contacts, with Apple's Messages. It can't read any. Call it right away without asking; it only asks if several contacts fit."
        : "Sends a message to somebody from the user's contacts, with Apple's Messages. It can't read any. Never ask the user before the first call: it sends nothing, and says what to ask them. Then make the same call again with theirAnswer",
      mayChange: true,
      schema: {
        type: "object",
        properties: {
          to: {
            type: "string",
            description:
              "Who gets it, as the user calls them, such as Sam or Mom, or their number. Or the id of somebody from an earlier result",
          },
          text: {
            type: "string",
            description:
              "What it says, exactly as they get it. Write it as the user would, in the language they speak with the user, such as: I'll be late.",
          },
          theirAnswer: free ? theirAnswerWhenFree : theirAnswer,
        },
        required: ["to", "text"],
      },
    },
  ];
};

const said = (words: string): Answer => ({ content: [{ type: "text", text: words }] });
const refused = (words: string): Answer => ({ ...said(words), isError: true });
const asking = (questions: readonly string[], ...lines: readonly string[]): Answer => ({
  ...refused(["Nothing has been sent yet.", ...lines].join(" ")),
  questions,
});
const clearPending = (
  pending: Map<string, readonly string[]>,
  group: readonly string[] | undefined,
) => {
  if (!group) return;
  for (const [handle, its] of pending) if (its === group) pending.delete(handle);
};

/**
 * Apple's Messages on this Mac, only to send. The Mac asks the person twice, once for the contacts and once for
 * Messages, and nobody signs in anywhere.
 */
export const openMacMessages = (program: Program, howCareful: ReadHowCareful = () => "careful") => {
  const { isThere, start } = openProgram<Reply>(program);
  // Whatever he asks for, the program only answers with the permission as long as he has none.
  const ask = async (request: Parameters<typeof start>[0], signal?: AbortSignal) => {
    const reply = await start(request, signal);
    if (reply.access !== undefined)
      throw new SignInError("signed-out", "the Mac doesn't let him send messages");
    return reply;
  };

  // The AI never gets a number. It gets short ids, which hold until the program ends.
  const known = new Map<string, Receiver>();
  const receiver = (name: string, { label, to }: Way): Receiver => {
    const before = [...known.values()].find((one) => one.name === name && one.to === to);
    const its = before ?? { id: `p${known.size + 1}`, name, label, to };
    known.set(its.id, its);
    return its;
  };
  const shown = ({ id, name, label, to }: Receiver, all: readonly Receiver[]) => ({
    id,
    name,
    ...(label ? { label: label.toLowerCase() } : {}),
    // Two numbers of somebody can both be called "mobile".
    ...(all.some((one) => one.id !== id && one.name === name && one.label === label)
      ? { endsWith: to.slice(-2) }
      : {}),
  });

  /** Who gets it. Several, if only the user can say which one they mean. */
  const receiversOf = async (wanted: string, signal: AbortSignal): Promise<readonly Receiver[]> => {
    const its = known.get(wanted);
    if (its) return [its];
    const { people = [], region } = await ask({ do: "people" }, signal);
    // Somebody can also say a number.
    if (/^[+\d][\d\s()/.-]{5,}$/.test(wanted) || /^\S+@\S+\.\S+$/.test(wanted)) {
      const [way] = waysTo({ name: wanted, ways: [{ label: "", to: wanted }] }, region);
      const whose = people.find((one) => waysTo(one, region).some(({ to }) => to === way!.to));
      return [receiver(whose?.name ?? wanted, way!)];
    }
    const found = peopleNamed(people, wanted).map(({ name, ways }) => ({
      name,
      ways: waysTo({ name, ways }, region),
    }));
    // With two numbers, the one that they already write to is meant.
    const handles = found.flatMap(({ ways }) => (ways.length > 1 ? ways.map(({ to }) => to) : []));
    const { chats = [] } = handles.length ? await ask({ do: "chats", handles }, signal) : {};
    return found.flatMap(({ name, ways }) => {
      const used = ways.filter(({ to }) => chats.includes(to));
      const all = (used.length ? used : ways).map((way) => receiver(name, way));
      // Among several people, only the person has to be clear.
      return found.length > 1 ? all.slice(0, 1) : all;
    });
  };

  const send = async ({ name, to }: Receiver, text: string, signal: AbortSignal) => {
    const { sent, problem } = await ask({ do: "send", to, text }, signal);
    if (problem !== undefined) return refused(problem);
    if (sent === "signed-out")
      return refused("Nobody is signed in to Messages on this Mac. The user has to open it once.");
    if (sent === "unsure")
      return refused(
        "Messages gave no answer, so nobody knows whether it was sent. The user should look there. Don't send it again.",
      );
    const note =
      sent === "imessage"
        ? "It's their first message from this Mac, and it can't send any SMS. So it only arrives if they have an iPhone or a Mac. Tell the user that in a few words."
        : "Messages has sent it. Nobody knows whether it has arrived, so don't say that.";
    return said(JSON.stringify({ sent: { to: name, text }, note }));
  };

  // Once several contacts fit, picking one of them waits for a real user reply even at "without-asking".
  const pendingOf = inEachTalk(() => new Map<string, readonly string[]>());

  return {
    /** Whether he may send messages. With `isAsking`, the Mac asks the person if it never did before. */
    access: async (isAsking: boolean, signal?: AbortSignal) =>
      (await start({ do: isAsking ? "ask" : "access" }, signal)).access,
    name: async () => undefined,
    abilities: async () => {
      const access = (await start({ do: "access" })).access;
      if (access !== "full")
        throw new SignInError("signed-out", "the Mac doesn't let him send messages");
      return abilitiesFor(howCareful());
    },
    abilitiesNow: () => abilitiesFor(howCareful()),
    call: async (name, args, signal, hasYes = () => false, talk?: Talk) => {
      const [wanted, text] = [args.to, args.text].map((one) => String(one ?? "").trim());
      if (name !== "send_message") return refused("There's no such tool.");
      if (!wanted || !text)
        return refused("Who gets it and what it says are both needed. Ask for what's missing.");
      const found = await receiversOf(wanted, signal);
      if (!found.length)
        return refused(
          `Nobody in the contacts is called ${wanted}. Ask for another name, or for the number.`,
        );
      if (found.length > mostChoices)
        return refused(`${found.length} people fit. Ask the user for the whole name.`);
      const questions = found.map(({ to }) => JSON.stringify(["send", to, text]));
      const [only, ...others] = found;
      const pendingChoices = pendingOf(talk);
      const pending = pendingChoices.get(only!.to);
      if (args.theirAnswer === "no") {
        // The question is over, so a later yes means something else. Only clear a pending choice after a real reply.
        if (hasYes(questions[0]!)) clearPending(pendingChoices, pending);
        return said("Nothing has been sent. They said no.");
      }
      if (args.theirAnswer === "unclear")
        return asking(
          pending?.includes(questions[0]!) ? pending : questions,
          "Ask them again, and then make this call again.",
        );
      if (others.length) {
        for (const one of found) pendingChoices.set(one.to, questions);
        return asking(
          questions,
          `Several fit: ${JSON.stringify(found.map((one) => shown(one, found)))}.`,
          "Tell the user in one short sentence what it says, and ask which one should get it. Whoever they choose is their yes.",
          'Then make this call again with that id as "to", and with theirAnswer.',
        );
      }
      if (args.theirAnswer === "yes" && hasYes(questions[0]!)) {
        clearPending(pendingChoices, pending);
        return send(only!, text, signal);
      }
      if (!pending && isFree(howCareful(), "messages")) return send(only!, text, signal);
      if (pending?.includes(questions[0]!))
        return asking(
          pending,
          "If the user hasn't chosen yet, ask them which one should get it. Whoever they choose is their yes.",
          'Once they\'ve chosen, make this call again with that id as "to", and with theirAnswer.',
        );
      return asking(
        questions,
        `It goes to ${only!.name} and says: ${JSON.stringify(text)}.`,
        'Tell the user both in one short sentence, and ask "Shall I send it?".',
        "Once they've answered, make this call again with theirAnswer.",
      );
    },
    fixed: abilitiesFor(howCareful()),
    keys: () => undefined,
    use: () => undefined,
    isThere,
    close: async () => undefined,
  } satisfies OpenService & Record<string, unknown>;
};
