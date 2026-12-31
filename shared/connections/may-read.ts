import type { Answer, HasYes } from "./service.ts";

/** What somebody has said yes to: only this one call, or whatever this tool does from now on. */
export type Allowed = "this once" | "from now on";

/** One request that Google holds back, and what goes with it once the person has said yes. */
export type Held = {
  readonly request: string;
  readonly with: (allowed: Allowed) => Readonly<Record<string, unknown>>;
};

/** Google keeps something back until the person says yes. */
export type Hidden = {
  // Google's own words about it.
  readonly message: string;
  // Whether the person can also allow it from now on. In an office, the administrator decides that.
  readonly canStay: boolean;
  readonly held: readonly Held[];
};

/** What Google has given out for this one question of theirs, for each request. It only does that once. */
export type Seen = Map<string, Readonly<Record<string, unknown>>>;

/**
 * What the person has answered. To read something, a yes is only for what Google had asked about before it. A yes to a
 * change has no `held`, and counts for whatever Google asks about this one change.
 */
export type Reply = {
  // Nothing with a no, or if it isn't clear.
  readonly allowed?: Allowed | undefined;
  readonly held?: readonly Held[];
  readonly seen?: Seen;
};

/**
 * Only for tools that read something. It has to say that nobody gets asked beforehand. Otherwise, OpenAI's small text
 * model asked "May I check your calendar?" in 10 of 16 tries, before Google wanted anything.
 */
export const theirAnswerToReading = {
  type: "string",
  enum: ["yes", "only this once", "no", "unclear"],
  description:
    "Leave this out and never ask the user whether you may look: they've allowed that already. Only if the result of this very call says that you have to ask them: what they answered then. Anything that isn't clearly a yes is a no or unclear",
};

const words = (question: string, allowed: Allowed) => `${question} ${allowed}`;
// Nobody answers an older question any more.
const mostOpen = 8;
type Open = Map<
  string,
  { readonly question: string; readonly held: readonly Held[]; readonly seen: Seen }
>;

/**
 * The questions of one conversation whether he may read something. Each of them holds what Google has asked about.
 */
export const openQuestions = () => {
  const open: Open = new Map();
  let count = 0;
  return {
    /**
     * What somebody has allowed with their answer. It's never more than what he asked for, because a yes to "from now
     * on" lets him read for months.
     */
    replyTo: (call: string, said: unknown, hasYes: HasYes): Reply => {
      const its = open.get(call);
      // Whoever asks him the same once more begins anew.
      if (!its || said === undefined) return {};
      const { held, question, seen } = its;
      if (said !== "yes" && said !== "only this once" && said !== "no") return { held, seen };
      // This also ends the question, so a later yes means something else.
      const asked = (["from now on", "this once"] as const).find((one) =>
        hasYes(words(question, one)),
      );
      if (asked || said === "no") open.delete(call);
      const allowed = said === "no" ? undefined : said === "yes" ? asked : asked && "this once";
      return { allowed, held, seen };
    },
    /**
     * What the AI hears then. In an office, Google mostly asks about what somebody from outside has sent, but an
     * administrator can want a yes for everything. So he says what the yes would allow, and not what Google asks about.
     */
    ask: (
      // The call that a yes counts for.
      call: string,
      { message, canStay, held }: Hidden,
      {
        what,
        soFar = "",
        next,
        seen = new Map(),
      }: {
        // What he could do then, such as "open this email" and "open all of your emails".
        readonly what: Readonly<Record<Allowed, string>>;
        readonly soFar?: string;
        // What goes into the next call. If it's missing, that's the same as in this one.
        readonly next?: Readonly<Record<string, unknown>>;
        readonly seen?: Seen | undefined;
      },
    ): Answer => {
      const question = `${call} ${(count += 1)}`;
      open.delete(call);
      open.set(call, { question, held, seen });
      for (const [oldest] of [...open].slice(0, -mostOpen)) open.delete(oldest);
      const allowed = canStay ? "from now on" : "this once";
      const lines = [
        `Google hides something until the user says yes. It says: ${message}`,
        soFar && `This much you can see already, so tell them that first: ${soFar}.`,
        `Then ask in one short sentence: "Google wants to know whether I may ${what[allowed]} ${allowed}. May I?"`,
        next
          ? `Once they've answered, call it with only ${JSON.stringify(next)} and theirAnswer.`
          : "Once they've answered, make this call again with theirAnswer.",
      ];
      return {
        content: [{ type: "text", text: lines.filter(Boolean).join(" ") }],
        isError: true,
        questions: [words(question, allowed)],
      };
    },
  };
};
