import { findProgram, openProgram, type Access, type Program } from "../mac-program/run.ts";
import type { Ability, Answer, OpenService } from "../service.ts";
import { SignInError } from "../sign-in.ts";

export const remindersProgram = "Boopler Reminders";
export const remindersAt = "mac:reminders";

/** How to start the program for the lists. There's none on Linux. */
export const findReminders = () => findProgram(remindersProgram, import.meta.dir);

export type List = {
  readonly id: string;
  readonly name: string;
  // Such as iCloud. Two lists can have the same name.
  readonly account: string;
};
export type Reminder = {
  readonly id: string;
  readonly title: string;
  readonly list: string;
  readonly when?: string;
  readonly notes?: string;
};
type Reply = {
  readonly access?: Access;
  readonly lists?: readonly List[];
  readonly reminders?: readonly Reminder[];
  readonly hasMore?: boolean;
  // Nobody has named a list, and there's no usual one.
  readonly needsList?: true;
  readonly problem?: string;
};

const text = (description: string) => ({ type: "string", description });
const whichList = "The name of the list, as the user calls it, such as shopping list";
const object = (
  properties: Readonly<Record<string, unknown>>,
  required: readonly string[] = [],
) => ({
  type: "object",
  properties,
  required,
});
const abilities: readonly Ability[] = [
  {
    name: "add_reminders",
    does: "Puts things on the user's lists in Apple's Reminders, such as the shopping list, or reminds them of something at a time. They're on their iPhone, too. It finds the list by itself, so don't look for it first",
    mayChange: true,
    schema: object(
      {
        titles: {
          type: "array",
          items: { type: "string" },
          description:
            "One for each thing, short and in the user's language, such as Coffee. Empty only for a new list without anything on it",
        },
        list: text(`${whichList}. The usual one if it's missing`),
        when: text(
          "Only if they want to be reminded: local time such as 2026-12-29T17:00, or a date such as 2026-12-29. At five means 17:00, unless they say in the morning",
        ),
        notes: text("Anything else worth keeping"),
        isNew: {
          type: "boolean",
          description: "Makes the list first. Only if there's none, and the user wants a new one",
        },
        theirAnswer: {
          type: "string",
          enum: ["yes", "no", "unclear"],
          description:
            "Leave this out, and never ask the user for the list beforehand. Only if the result of this very call says that you have to ask them: yes if they've chosen exactly the list in this call, also a new one. Anything else that they say is a no or unclear",
        },
      },
      ["titles"],
    ),
  },
  {
    name: "find_reminders",
    does: "Shows what's still open on one of the user's lists in Apple's Reminders, or on all of them",
    mayChange: false,
    schema: object({ list: text(`${whichList}. All of them if it's missing`) }),
  },
  {
    name: "complete_reminder",
    does: "Ticks something off in Apple's Reminders, also when the user says that they've done or bought it",
    mayChange: true,
    schema: object({ id: text("Its id from find_reminders") }, ["id"]),
  },
];

const plain = (words: string) =>
  words
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
// People say "shopping list", and theirs is called "Groceries" or "Einkaufen".
const shopping =
  /^(?:shopping|groceries|grocery|food|einkauf\w*|lebensmittel|poschti\w*|supermar\w*|zum kaufen|to buy)$/;
/** What's left of a name without the words that say nothing: "my shopping list" is "shopping". */
const coreOf = (name: string) =>
  plain(name)
    .replace(/^(?:my|our|the|meine|unsere|die) /, "")
    .replace(/ ?(?:list|liste)$/, "");

// A short word can be the beginning of too many others.
const hasWord = (name: string, word: string) =>
  ` ${plain(name)} `.includes(word.length > 2 ? ` ${word}` : ` ${word} `);

/**
 * The lists that somebody can mean: only those that fit best. There can be several, and other people may see what's on
 * one of them. So nobody guesses here.
 */
export const listsCalled = (lists: readonly List[], wanted: string, isNew = false) => {
  const core = coreOf(wanted);
  const isShopping = shopping.test(core);
  const ways: readonly ((name: string) => boolean)[] = [
    (name) => name.trim().toLowerCase() === wanted.toLowerCase(),
    (name) => core !== "" && plain(name) === plain(wanted),
    (name) => core !== "" && coreOf(name) === core,
    (name) => isShopping && shopping.test(coreOf(name)),
    // "The Rome trip list" is "Trip Rome". Whoever wants a new one gets it, also if there's one with a similar name.
    (name) => !isNew && core.length > 2 && core.split(" ").every((word) => hasWord(name, word)),
  ];
  for (const fits of ways) {
    const found = lists.filter(({ name }) => fits(name));
    if (found.length) return found;
  }
  return [];
};

// What he can offer with his question: a list, a new one, or the one in an account that he has named.
const newOne = "a new list";
// He only wants to know which one to read out. That's no answer to where something goes. If he has asked about that
// before, it stays open meanwhile.
const reading = "only looking";
const adding = "where something goes";
const byAccount = "the list in an account";
const whereIs = ({ id }: List) => `list ${id}`;
const namesOf = (lists: readonly List[]) => lists.map(({ name }) => name).join(", ") || "none";

const said = (value: unknown): Answer => ({
  content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }],
});
const refused = (words: string): Answer => ({ ...said(words), isError: true });

/** The lists in Apple's Reminders on this Mac. The Mac asks the person once, and nobody signs in anywhere. */
export const openMacReminders = (program: Program) => {
  const { isThere, start } = openProgram<Reply>(program);
  // Whatever he asks for, the program only answers with the permission as long as he has none.
  const ask = async (request: Parameters<typeof start>[0], signal?: AbortSignal) => {
    const reply = await start(request, signal);
    if (reply.access !== undefined)
      throw new SignInError("signed-out", "the Mac doesn't let him into the reminders");
    return reply;
  };

  // Their own ids are long, so the AI gets short ones, which hold until the program ends.
  const known = new Map<string, string>();
  const shortOf = (id: string) => {
    const before = [...known].find(([, its]) => its === id)?.[0];
    const short = before ?? `r${known.size + 1}`;
    known.set(short, id);
    return short;
  };
  const shown = ({ id, ...rest }: Reminder) => ({ id: shortOf(id), ...rest });

  return {
    /** Whether he may use the lists. With `isAsking`, the Mac asks the person if it never did before. */
    access: async (isAsking: boolean, signal?: AbortSignal) =>
      (await start({ do: isAsking ? "ask" : "access" }, signal)).access,
    name: async () => undefined,
    abilities: async () => {
      await ask({ do: "lists" });
      return abilities;
    },
    call: async (tool, args, signal, _hasYes, _talk, lastAsked = () => undefined) => {
      if (tool === "complete_reminder") {
        const id = known.get(String(args.id));
        if (!id) return refused("Nothing has this id. Look at the list first.");
        const { reminders = [], problem } = await ask({ do: "complete", id }, signal);
        return problem === undefined ? said({ tickedOff: reminders.map(shown) }) : refused(problem);
      }
      const isAdding = tool === "add_reminders";
      const isNew = isAdding && args.isNew === true;
      if (!isAdding && tool !== "find_reminders") return refused("There's no such tool.");
      const titles = [args.titles].flat().flatMap((one) => String(one ?? "").trim() || []);
      if (isAdding && !titles.length && !isNew) return refused("What it is, is missing.");
      const wanted = String(args.list ?? "").trim();
      // Other people may see what's on a list, and a Mac doesn't say on which one. So as soon as he has asked where
      // something belongs, only a list from this very question gets anything, and only exactly this, with their yes.
      const all = titles.map((one) => plain(one) || one).toSorted();
      const things = isAdding
        ? `what ${JSON.stringify([all, args.when ?? "", args.notes ?? ""])}`
        : reading;
      const before = lastAsked();
      const offers = (one: string) =>
        before?.state === "answered" && before.questions.includes(one);
      const askAgain = (words: string, questions: readonly string[]): Answer => ({
        ...refused(`Nothing has happened yet, because ${words}`),
        questions,
      });
      const isOpen = before?.questions.includes(adding) === true;
      const asking = (words: string, ...offered: readonly string[]) =>
        askAgain(words, [...(isAdding || isOpen ? [adding] : []), things, ...offered]);
      // After several lists have come up while he was looking, he needs a yes for any of them, also in the same breath.
      const isLooking = before?.questions.includes(reading) === true;
      if (isAdding && before?.state === "just asked" && !isLooking)
        return askAgain(
          "they haven't answered yet. Ask them first, and wait for what they say.",
          before.questions,
        );
      const { theirAnswer } = args;
      const isNo = isAdding && theirAnswer === "no";
      // An AI sometimes writes down a no although nobody was asked, or because they want something else now.
      if (isNo && !offers(things))
        return said(
          "Nothing has happened yet, because they weren't asked about this. Make this call again without theirAnswer.",
        );
      const { lists = [] } = wanted ? await ask({ do: "lists" }, signal) : {};
      const chosen = lists.filter(({ id }) => id === known.get(wanted));
      const called = wanted ? listsCalled(lists, wanted, isNew) : [];
      // "The one at work", after he has named the accounts of two lists with the same name.
      const at = lists.filter(
        (one) => offers(byAccount) && offers(whereIs(one)) && plain(one.account) === plain(wanted),
      );
      const found = [chosen, called, isNew ? [] : at].find((some) => some.length) ?? [];
      const [list] = found;
      if (isNo && (found.length !== 1 || offers(whereIs(list!))))
        return said(
          `Nothing has been added, because they said no.${list ? " If they've just named this list, that's a yes, so make this call again with it." : ""}`,
        );
      if (found.length > 1) {
        const choice = found.map(({ id, name, account }) => ({ id: shortOf(id), name, account }));
        // He has just asked that, so it only needs their choice.
        if (offers(things) && offers(byAccount) && found.every((one) => offers(whereIs(one))))
          return said(
            `Nothing has happened yet, because several lists fit: ${JSON.stringify(choice)}. If they've chosen one of them, make this call again with its id as the list. If not, ask them again.`,
          );
        return asking(
          `several lists fit: ${JSON.stringify(choice)}. ${
            isAdding
              ? "Ask the user which one they mean. Once they've chosen, make this call again with its id as the list, and with theirAnswer."
              : "If they want to put something on it, call add_reminders right now with the same words for the list, and it tells you what to ask. Otherwise ask the user which one they mean, and then make this call again with its id as the list."
          }`,
          byAccount,
          ...found.map(whereIs),
        );
      }
      if (wanted && !list && !isNew) {
        const missing = `there's no list called ${wanted}. There are: ${namesOf(lists)}.`;
        return isAdding
          ? asking(
              `${missing} Ask the user whether you should make it. If they want that, make this call again with isNew and theirAnswer.`,
              newOne,
            )
          : refused(`Nothing was found, because ${missing} Tell the user.`);
      }
      if (!isAdding && isLooking && !isOpen) before?.end();
      // The usual list is the one that they've chosen in the settings, so that needs no question. The AI only knows an id
      // from a question. So that's a choice, too, even if the question is over.
      const its = list ? whereIs(list) : isNew ? newOne : undefined;
      if (isAdding && its && (before || chosen.length)) {
        if (!offers(its) || !offers(things)) {
          const isTwin = lists.some(({ id, name }) => id !== list?.id && name === list?.name);
          const goal = list
            ? `put ${titles.join(" and ")} on ${list.name}${isTwin ? ` in ${list.account}` : ""}`
            : `make the list ${wanted}${titles.length ? ` with ${titles.join(" and ")}` : ""}`;
          const more = [
            args.when && `for ${args.when}`,
            args.notes && `with the note "${args.notes}"`,
          ];
          return asking(
            `they haven't said yes to that yet. Ask them: "Shall I ${[goal, ...more].filter(Boolean).join(", ")}?" Once they've answered, make exactly this call again with theirAnswer.`,
            its,
          );
        }
        if (theirAnswer === "unclear")
          return askAgain(
            "it isn't clear which list they mean. Ask them again.",
            before!.questions,
          );
        if (theirAnswer !== "yes")
          return said(
            "Nothing has happened yet, because they were asked which list it is. If they've chosen this one, make this call again with theirAnswer. If not, ask them again.",
          );
        before!.end();
      }
      const {
        lists: every = [],
        reminders = [],
        hasMore,
        needsList,
        problem,
      } = await ask(
        isAdding
          ? {
              do: "add",
              titles,
              ...(list ? { list: list.id } : wanted ? { newList: wanted } : {}),
              ...(args.when ? { when: String(args.when) } : {}),
              ...(args.notes ? { notes: String(args.notes) } : {}),
            }
          : { do: "find", ...(list ? { list: list.id } : {}) },
        signal,
      );
      if (needsList) {
        const { lists: existing = [] } = await ask({ do: "lists" }, signal);
        return asking(
          existing.length
            ? `there's no usual list. Ask the user on which one this belongs. There are: ${namesOf(existing)}. Once they've chosen, make this call again with that list and theirAnswer, and with isNew if it's a new one.`
            : "there's no list yet. Ask the user whether you should make one, and what it's called.",
          newOne,
          ...existing.map(whereIs),
        );
      }
      if (problem !== undefined) return refused(problem);
      return said({
        // Without its name, an AI takes an empty list for a missing one.
        ...(list ? { list: list.name } : wanted ? { newList: wanted } : {}),
        [isAdding ? "added" : "open"]: reminders.map(shown),
        ...(hasMore ? { hasMore } : {}),
        // An empty list has nothing that names it. Some AIs always look first. Then they took one of two trips by
        // themselves.
        ...(every.length
          ? {
              lists: every.map(({ name }) => name),
              note: "To add something, give add_reminders the list in the user's own words, such as trip. It finds out whether several fit, and then you ask them",
            }
          : {}),
      });
    },
    fixed: abilities,
    keys: () => undefined,
    use: () => undefined,
    isThere,
    close: async () => undefined,
  } satisfies OpenService & Record<string, unknown>;
};
