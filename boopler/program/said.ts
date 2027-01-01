import { join } from "node:path";

import type { Stretch } from "../../shared/memory/record.ts";
import { readPrivateJson } from "../../shared/private-file.ts";
import type { ConversationObserver } from "../../shared/v3-parts.ts";
import type { Said, Used } from "../app/state.ts";
import { createSavedFile } from "./saved-file.ts";

/** A stretch of speech, as the voice service cuts it. */
interface Part {
  role: string;
  number: unknown;
  text: string;
  isOpen: boolean;
}

/** One question with its answer. Both can have several parts, because people pause. */
interface Turn {
  id: string;
  at: string;
  until?: string | undefined;
  asked: Part[];
  answered: Part[];
  used: Used[];
  /** "That's all, thanks." It ends the conversation and asks for nothing. */
  isGoodbye?: boolean;
}

type StoredSaid = Said & { until?: string | undefined };

interface Talk {
  boopler: string;
  startedAt: string;
  turns: Turn[];
}

const kept = 500;
const legacyTurnMs = 5 * 60_000;

const isText = (value: unknown): value is string => typeof value === "string";

function readSaid(value: unknown): StoredSaid[] {
  if (typeof value !== "object" || value === null) return [];
  let { at, boopler, done, id, said, until, used, ...rest } = value as Record<string, unknown>;
  if (![at, boopler, done, id, said].every(isText) || !Array.isArray(used)) return [];
  return [
    {
      ...(rest as Omit<Said, "at" | "boopler" | "done" | "id" | "isRunning" | "said" | "used">),
      id: id as string,
      boopler: boopler as string,
      at: at as string,
      said: said as string,
      done: done as string,
      used: used as Used[],
      isRunning: false,
      ...(isText(until) ? { until } : {}),
    },
  ];
}

/** The voice service writes a space before some commas. */
const textOf = (parts: Part[]) =>
  parts
    .map(({ text }) => text)
    .join(" ")
    .replaceAll(/\s+(?=[,.!?;:…])/g, "")
    .replaceAll(/\s+/g, " ")
    .trim();

const isForHim = ({ answered, used }: Turn) => answered.length > 0 || used.length > 0;
const isQuestion = (turn: Turn) => isForHim(turn) && !turn.isGoodbye;
const shown = ({ at, boopler, done, id, isRunning, said, used }: StoredSaid): Said => ({
  id,
  boopler,
  at,
  said,
  done,
  used,
  isRunning,
});

/**
 * What people asked, and what he did. It stays on this computer.
 *
 * Only what he answered or acted on is kept. Whatever else people in the room say to each other is none of our business, so it is
 * thrown away as soon as the conversation goes on.
 */
export async function openSaid(
  folder: string,
  onChange: () => void,
  onProblem: (error: unknown) => void,
) {
  let file = join(folder, "said.json");
  let read = await readPrivateJson(file);
  let past = (Array.isArray(read?.entries) ? read.entries : []).flatMap(readSaid);
  let talks = new Map<string, Talk>();
  let { done, save } = createSavedFile(file, () => ({ version: 1, entries: past }), onProblem);

  const show = (
    { boopler }: Talk,
    { answered, asked, at, id, used }: Turn,
    isNow: boolean,
  ): Said => ({
    id,
    boopler,
    at,
    said: textOf(asked),
    done: textOf(answered),
    used,
    isRunning: isNow && (answered.length === 0 || answered.some(({ isOpen }) => isOpen)),
  });

  const finishTalk = (talk: Talk, excludeId?: string): StoredSaid[] =>
    talk.turns
      .filter((turn) => turn.id !== excludeId && isQuestion(turn))
      .map((turn) => ({
        ...show(talk, turn, false),
        ...(turn.until !== undefined ? { until: turn.until } : {}),
      }))
      .filter(({ said }) => said !== "");

  /** The newest one first. */
  const now = () =>
    [...talks.values()].flatMap((talk) =>
      talk.turns
        .filter(isQuestion)
        .map((turn) => show(talk, turn, true))
        .filter(({ said }) => said !== ""),
    );

  const list = () =>
    [...past.map(shown), ...now()].toSorted(
      (a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id),
    );

  /** Takes the parts of a conversation as the voice service reports them. */
  const record: ConversationObserver = (event, fields) => {
    let talk = talks.get(String(fields.conversationId));
    if (event !== "part" || !talk) return;
    let { at: partAt, part: number, role, state, words } = fields;
    if (state === "interrupted" || !isText(role)) return;
    let last = talk.turns.at(-1);
    let owner = talk.turns.find((turn) =>
      [...turn.asked, ...turn.answered].some((one) => one.role === role && one.number === number),
    );
    let part = owner
      ? [...owner.asked, ...owner.answered].find(
          (one) => one.role === role && one.number === number,
        )
      : undefined;
    if (!part) {
      part = { role, number, text: "", isOpen: true };
      if (role === "user") {
        if (!last || isForHim(last)) {
          last = {
            id: crypto.randomUUID(),
            at: isText(partAt) ? partAt : new Date().toISOString(),
            asked: [],
            answered: [],
            used: [],
          };
          talk.turns.push(last);
        }
        owner = last;
        last.asked.push(part);
      } else {
        owner = last;
        last?.answered.push(part);
      }
    }
    if (owner && isText(partAt)) {
      if (partAt < owner.at) owner.at = partAt;
      if (owner.until === undefined || partAt > owner.until) owner.until = partAt;
    }
    if (state !== "partial") {
      part.isOpen = false;
      let text = (words as { text?: unknown } | undefined)?.text;
      if (isText(text)) part.text = text;
    }
    onChange();
  };

  return {
    list,
    record,
    begins(boopler: string, conversation: string) {
      talks.set(conversation, { boopler, startedAt: new Date().toISOString(), turns: [] });
    },
    /** Since when he has been talking. */
    beganAt: (boopler: string) =>
      [...talks.values()].find((talk) => talk.boopler === boopler)?.startedAt ??
      new Date().toISOString(),
    used(conversation: string, used: Used) {
      talks.get(conversation)?.turns.at(-1)?.used.push(used);
      onChange();
    },
    goodbye(conversation: string) {
      let last = talks.get(conversation)?.turns.at(-1);
      // Whoever says "Lights off, and goodbye" did ask for something.
      if (last && last.used.length === 0) last.isGoodbye = true;
      onChange();
    },
    ends(conversation: string) {
      let talk = talks.get(conversation);
      talks.delete(conversation);
      if (!talk) return;
      let ended = finishTalk(talk);
      if (ended.length) {
        past = [...past, ...ended].slice(-kept);
        save();
      }
      onChange();
    },
    /** One entry from the list, and the time stretch covering its question and answer in memory. */
    forgetOne(id: string): { boopler: string; stretch: Stretch } | undefined {
      let entry = past.find((one) => one.id === id);
      if (entry) {
        let to = entry.until;
        if (to === undefined || to < entry.at) {
          let next = [
            ...past.filter(({ boopler }) => boopler === entry.boopler).map(({ at }) => at),
            ...[...talks.values()]
              .filter(({ boopler }) => boopler === entry.boopler)
              .flatMap(({ startedAt, turns }) => [startedAt, ...turns.map(({ at }) => at)]),
          ]
            .filter((at) => at > entry.at)
            .toSorted()[0];
          let cap = Math.min(
            Date.parse(entry.at) + legacyTurnMs,
            next ? Date.parse(next) - 1 : Number.POSITIVE_INFINITY,
          );
          to = new Date(Math.max(Date.parse(entry.at), cap)).toISOString();
        }
        past = past.filter((one) => one.id !== id);
        onChange();
        save();
        return { boopler: entry.boopler, stretch: { from: entry.at, to } };
      }
      for (let [conversation, talk] of talks) {
        let index = talk.turns.findIndex((turn) => turn.id === id);
        if (index === -1) continue;
        let turn = talk.turns[index]!;
        let isOpenTail =
          index === talk.turns.length - 1 &&
          (turn.answered.length === 0 || turn.answered.some(({ isOpen }) => isOpen));
        let stretch: Stretch = isOpenTail
          ? { from: turn.at }
          : { from: turn.at, to: turn.until ?? turn.at };
        let keptTurns = finishTalk(talk, id);
        talks.delete(conversation);
        if (keptTurns.length) past = [...past, ...keptTurns].slice(-kept);
        onChange();
        save();
        return { boopler: talk.boopler, stretch };
      }
      return undefined;
    },
    /** Everything, or only what these have heard and said in this time. */
    forget(stretches?: ReadonlyMap<string, Stretch>) {
      let stays = (boopler: string, at: string) => {
        let one = stretches ? stretches.get(boopler) : { from: "" };
        return !one || at < one.from || (one.to !== undefined && at >= one.to);
      };
      past = past.filter(({ at, boopler }) => stays(boopler, at));
      // This conversation ends soon, and until then nobody writes down any more of it.
      for (let [conversation, { boopler, startedAt }] of talks)
        if (!stays(boopler, startedAt)) talks.delete(conversation);
      onChange();
      save();
    },
    saved: done,
  };
}

export type SaidList = Awaited<ReturnType<typeof openSaid>>;
