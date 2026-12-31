import { totalmem } from "node:os";
import { join } from "node:path";

import { llamaServerFor, type LlamaServerError } from "../../shared/models/llama-server.ts";
import { DownloadError, type DownloadProblem, type Models } from "../../shared/models/models.ts";
import { readPrivateJson, writePrivateJson } from "../../shared/private-file.ts";
import { findOnDisk, type Stores } from "../../shared/text-ais/local/files.ts";
import { findLocalAis } from "../../shared/text-ais/local/find.ts";
import { foundAi } from "../../shared/text-ais/local/found.ts";
import {
  aisHere,
  asleep,
  hasAlready,
  idFor,
  staysHere,
  suggestOne,
  type AiHere,
  type Tried,
} from "../../shared/text-ais/local/here.ts";
import { ownOffersFor } from "../../shared/text-ais/local/own-models.ts";
import {
  openOwnAi,
  type OwnAi,
  type OwnAiOptions,
  type TheirModel,
} from "../../shared/text-ais/local/own.ts";
import { findChips, type Chip } from "../../shared/text-ais/local/speed.ts";
import type { TextAi } from "../../shared/text-ais/text-ai.ts";
import type { FoundAi, LocalAis, LocalProblem, UsedLocalAi } from "../app/state.ts";
import type { Log } from "./voice.ts";

/** Which one he runs on. `its` is how he reaches one that somebody already had, and only that says whether their words are sure to stay here. */
type Used =
  | Extract<UsedLocalAi, { kind: "own" }>
  | (Omit<Extract<UsedLocalAi, { kind: "found" }>, "staysHere"> & Pick<AiHere, "its">);

/** What's on this computer. For trying things out, that's all made up. */
export interface LocalAiAt {
  ports: readonly number[];
  stores: Stores;
  chips: readonly Chip[];
  /** In bytes. */
  memory: number;
  /** Downloads nothing, and runs nothing. */
  models: Models;
  server: NonNullable<OwnAiOptions["server"]>;
}

export interface LocalAiOptions {
  folder: string;
  models: Models;
  at?: LocalAiAt | undefined;
  /** Whether somebody is talking with him right now. */
  isTalking: () => boolean;
  onChange: () => void;
  /** Everything for this one has arrived, and somebody is still waiting for it. */
  onReady: (id: string) => void;
  /** Somebody has picked another one. Whatever still asks the last one has to end now, or it would start again only for that. */
  onLeave: () => void;
  log: Log;
}

const problems: Record<DownloadProblem, LocalProblem> = {
  offline: "offline",
  "no-room": "no-room",
  "wrong-sum": "failed",
  failed: "failed",
};
/** Whatever is larger can't start on this computer. */
const mostOfMemory = 0.85;
const idOf = ({ name }: { name: string }) => `own ${name}`;

/** Without the way to it, because no page needs that. */
function toPage(used: Used): UsedLocalAi {
  if (used.kind === "own") return used;
  let { its, ...rest } = used;
  return { ...rest, staysHere: staysHere(its) };
}
/** Older versions didn't check Ollama, or trusted other programs, too. From now on, each request goes by the same rule. */
function fromBefore(used: Used): Used {
  if (used.kind === "own") return { ...used, id: idOf(used) };
  if ("at" in used.its) return used;
  let its = { ...used.its, isProven: used.its.isProven ?? used.its.kind === "ollama" };
  return { ...used, id: idFor(its), is: used.is ?? "known", its };
}
const toFound = ({ isLoaded, its, weight, ...rest }: AiHere): FoundAi => ({
  ...rest,
  staysHere: staysHere(its),
  is: "at" in its ? "file" : isLoaded ? "running" : "known",
  bytes: weight?.bytes,
});

/** The AIs on this computer: what somebody already has, and what he brings himself. */
export async function openLocalAi({
  at,
  folder,
  isTalking,
  log,
  models,
  onChange,
  onLeave,
  onReady,
}: LocalAiOptions) {
  let file = join(folder, "local-ai.json");
  let saved = (await readPrivateJson(file).catch(() => undefined)) as
    | { used?: Used; tried?: Record<string, Tried> }
    | undefined;
  let tried = saved?.tried ?? {};
  let used = saved?.used && fromBefore(saved.used);

  let here: readonly AiHere[] | undefined;
  let needed: readonly string[] = [];
  let chips: readonly Chip[] = at?.chips ?? [];
  let problem: LocalProblem | undefined;
  let getting: (NonNullable<LocalAis["getting"]> & { stop: AbortController }) | undefined;
  /** The one that somebody has picked, while something for it is still missing. */
  let awaited: string | undefined;

  // Not every computer can run a model for him, such as an old Mac with an Intel processor.
  let canRun = at !== undefined || llamaServerFor() !== undefined;
  let memory = at?.memory ?? totalmem();
  let offers = () => (canRun ? ownOffersFor(chips, memory) : []);
  let ours = new Map(offers().map(({ model }) => [idOf(model), open(idOf(model), model)]));
  let areHere = new Set<string>();
  await lookForOurs();
  /** The files of somebody else that he has run himself. */
  let theirs = new Map<string, OwnAi>();

  function open(id: string, model: OwnAiOptions["model"]) {
    return openOwnAi({
      model,
      models: at?.models ?? models,
      ...(at ? { server: at.server } : {}),
      onProblem: (why) => failed(id, why),
    });
  }

  function failed(id: string, why: LlamaServerError["why"]) {
    let isOurs = ours.has(id);
    problem = why === "failed" && !isOurs ? "cant-run" : why;
    log("own-ai-stopped", { why, isOurs });
    onChange();
    if (problem !== "cant-run") return;
    // So he doesn't suggest it a second time. And the page shows what else there is.
    tried = { ...tried, [id]: { right: 0, all: 0, isSlow: false } };
    void save();
    void find();
  }

  async function find() {
    let [programs, disk, its] = await Promise.all([
      findLocalAis(at),
      canRun ? findOnDisk(at?.stores) : { files: [], needed: [] },
      at?.chips ?? findChips(),
      lookForOurs(),
    ]);
    chips = its;
    here = aisHere(
      programs,
      disk.files.filter(({ bytes }) => bytes < mostOfMemory * memory),
    );
    needed = asleep(programs, disk);
    onChange();
  }

  async function lookForOurs() {
    let all = await Promise.all([...ours].map(async ([id, ai]) => (await ai.isHere()) && id));
    areHere = new Set(all.filter((id) => id !== false));
  }

  /** The server for the one that he runs on, if that's ours. */
  function serverOf(one: Used | undefined): OwnAi | undefined {
    if (one?.kind === "own") return ours.get(one.id);
    if (!one || !("at" in one.its)) return undefined;
    let its = theirs.get(one.id);
    if (!its) {
      let model: TheirModel = { ...one.its, name: one.name };
      its = open(one.id, model);
      theirs.set(one.id, its);
    }
    return its;
  }

  const save = () => writePrivateJson(file, { version: 2, ...(used ? { used } : {}), tried });

  async function use(next: Used | undefined) {
    let before = used;
    let last = serverOf(before);
    used = next;
    problem = undefined;
    if (before?.id !== next?.id) onLeave();
    if (last && last !== serverOf(next)) {
      // Nobody has room for two of them. And what he has read for somebody else's can be a gigabyte.
      await last.stop();
      if (before?.kind === "found") await last.remove();
    }
    await save();
    onChange();
  }

  async function get(id: string, ai: OwnAi) {
    if (getting?.id === id) return;
    // Somebody has changed their mind. What's here of the other one stays.
    getting?.stop.abort();
    let stop = new AbortController();
    let mine = (getting = { id, done: 0, bytes: ai.bytes, stop });
    problem = undefined;
    onChange();
    let isHere = false;
    try {
      await ai.fetch({
        signal: stop.signal,
        onProgress: ({ done }) => {
          mine.done = done;
          if (getting === mine) onChange();
        },
      });
      isHere = true;
      if (ours.has(id)) areHere.add(id);
    } catch (error) {
      if (!stop.signal.aborted) {
        problem = error instanceof DownloadError ? problems[error.why] : "failed";
        log("no-own-ai", { problem });
      }
    }
    if (getting === mine) getting = undefined;
    onChange();
    let isWanted = () => isHere && awaited === id;
    // That can be hours later, and nobody gets interrupted for it.
    while (isWanted() && isTalking()) await Bun.sleep(1_000);
    if (isWanted()) onReady(id);
  }

  // Somebody has cleaned up on this computer.
  let first = serverOf(used);
  if (first && !(await first.isHere())) used = undefined;

  return {
    state(): LocalAis {
      let pick = here && suggestOne(here, { chips, memoryBytes: memory, tried });
      return {
        found: here?.map(toFound),
        pick,
        asleep: [...needed],
        own: offers()
          // Nobody needs a second one of the same.
          .filter(({ model }) => areHere.has(idOf(model)) || !hasAlready(here ?? [], model.name))
          .map(({ isQuick, model }) => {
            let id = idOf(model);
            return {
              id,
              name: model.name,
              maker: model.maker,
              isSmall: model.isSmall ?? false,
              bytes: ours.get(id)!.bytes,
              isHere: areHere.has(id),
              isQuick: tried[id] ? !tried[id].isSlow : isQuick,
            };
          }),
        getting: getting && { id: getting.id, done: getting.done, bytes: getting.bytes },
        used: used && toPage(used),
        problem,
      };
    },
    isUsed: () => used !== undefined,
    /** Nobody of us has tried out what somebody already had. */
    isTheirs: () => used?.kind === "found",
    /** The ID of one that could send what it hears somewhere else. Missing if everything stays on this computer. */
    unsure: () => (used?.kind === "found" && !staysHere(used.its) ? used.id : undefined),

    find() {
      // Whatever went wrong before that is over, but he still can't run the one that he can't run.
      if (problem !== "cant-run") problem = undefined;
      // What he found the last time can be gone by now, and nobody should click on that.
      here = undefined;
      onChange();
      return find();
    },
    /**
     * Only something from his own list, so no page can send him anywhere else. If something for it is still missing, he gets it now, and
     * says so once it's here.
     */
    async use(id: string): Promise<"ready" | "getting" | "unknown"> {
      let own = ours.get(id);
      let found = here?.find((one) => one.id === id);
      let next: Used | undefined;
      if (own) next = { kind: "own", id, name: id.replace(/^own /, "") };
      else if (found) {
        let { canLink, is, name, program } = toFound(found);
        next = { kind: "found", id, name, program, is, canLink, its: found.its };
      }
      if (!next) return "unknown";
      let ai = serverOf(next);
      awaited = id;
      if (ai && !(await ai.isHere())) {
        void get(id, ai);
        return "getting";
      }
      await use(next);
      return "ready";
    },
    /** Whether somebody still wants him to change to this one. */
    isAwaited: (id: string) => awaited === id,
    /** What's here already stays, and the next time he goes on from there. */
    stopGetting: () => getting?.stop.abort(),

    /** How the one that he runs on did in the first test. The next time, he suggests something better. */
    async note(result: Tried) {
      if (!used) return;
      tried = { ...tried, [used.id]: result };
      await save();
      onChange();
    },

    /** One that he has brought himself goes away with its large file. What somebody already had stays, of course. */
    async forget() {
      let last = used;
      await use(undefined);
      if (last?.kind !== "own") return;
      areHere.delete(last.id);
      // While he gets another one, that file only goes away after that.
      void serverOf(last)!.remove();
    },
    /** Somebody has picked another AI, so this one gives its memory back. */
    async rest() {
      awaited = undefined;
      onLeave();
      await serverOf(used)?.stop();
    },
    textAi(): TextAi | undefined {
      if (used?.kind === "found" && "url" in used.its) return foundAi(used.its);
      return serverOf(used)?.textAi();
    },
    async close() {
      getting?.stop.abort();
      await serverOf(used)?.stop();
    },
  };
}

export type LocalAi = Awaited<ReturnType<typeof openLocalAi>>;
