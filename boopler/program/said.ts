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
  asked: Part[];
  answered: Part[];
  used: Used[];
  /** "That's all, thanks." It ends the conversation and asks for nothing. */
  isGoodbye?: boolean;
}

interface Talk {
  boopler: string;
  startedAt: string;
  turns: Turn[];
}

const kept = 500;

const isText = (value: unknown): value is string => typeof value === "string";

function readSaid(value: unknown): Said[] {
  if (typeof value !== "object" || value === null) return [];
  let { at, boopler, done, id, said, used } = value as Record<string, unknown>;
  if (![at, boopler, done, id, said].every(isText) || !Array.isArray(used)) return [];
  return [{ ...(value as Said), isRunning: false }];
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

  /** The newest one first. */
  const now = () =>
    [...talks.values()].flatMap((talk) =>
      talk.turns
        .filter(isQuestion)
        .map((turn) => show(talk, turn, true))
        .filter(({ said }) => said !== ""),
    );

  const list = () =>
    [...past, ...now()].toSorted((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));

  /** Takes the parts of a conversation as the voice service reports them. */
  const record: ConversationObserver = (event, fields) => {
    let talk = talks.get(String(fields.conversationId));
    if (event !== "part" || !talk) return;
    let { part: number, role, state, words } = fields;
    if (state === "interrupted" || !isText(role)) return;
    let last = talk.turns.at(-1);
    let part = talk.turns
      .flatMap(({ answered, asked }) => [...asked, ...answered])
      .find((one) => one.role === role && one.number === number);
    if (!part) {
      part = { role, number, text: "", isOpen: true };
      if (role === "user") {
        if (!last || isForHim(last)) {
          last = {
            id: crypto.randomUUID(),
            at: new Date().toISOString(),
            asked: [],
            answered: [],
            used: [],
          };
          talk.turns.push(last);
        }
        last.asked.push(part);
      } else last?.answered.push(part);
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
      let ended = talk.turns
        .filter(isQuestion)
        .map((turn) => show(talk, turn, false))
        .filter(({ said }) => said !== "");
      if (ended.length) {
        past = [...past, ...ended].slice(-kept);
        save();
      }
      onChange();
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
