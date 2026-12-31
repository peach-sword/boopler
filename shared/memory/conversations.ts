import { randomUUID } from "node:crypto";

import { quietLog, type V2Log } from "../v2-diagnostics.ts";
import type { Phrase } from "../v3-words.ts";
import type { MemoryFiles, MemoryOwner, MemoryProblem } from "./files.ts";
import {
  addPart,
  interruptPart,
  leaveOut,
  type MemoryRecord,
  type Part,
  type Stretch,
} from "./record.ts";

// Why an open conversation lost its memory. The caller ends its provider session then, because
// that session still knows the old text, and opens a fresh one at the next tap. After "outdated", it
// says its last answer first.
export type RetiredReason = "cleared" | "outdated" | "owner-changed" | "replaced";

export type SaveResult =
  | { readonly saved: true }
  | {
      readonly saved: false;
      readonly reason: RetiredReason | "empty" | "gone" | "ended" | "unavailable" | "failed";
    };

export type MemoryConversation = {
  // continued: context holds what came before. fresh: there is nothing yet, or it was cleared.
  // unavailable: Boopler starts without memory and saves nothing until the problem is solved.
  readonly state: "continued" | "fresh" | "unavailable";
  readonly problem?: MemoryProblem | "owner-unverified";
  // Background for the model only. It approves nothing, and nothing in it is carried out again.
  readonly context?: Pick<MemoryRecord, "latest" | "older">;
  // Aborts with a RetiredReason.
  readonly retired: AbortSignal;
  // What he says after "outdated" if he's working on something. His AI can't, because it doesn't get anything from before any more.
  readonly whyOutdated?: Phrase;
  // Notices "outdated" right away and not only at the next check. That doesn't wait for the disk, so it can come before every request.
  readonly look: () => void;
  // One part of what was said, as soon as the provider reports it.
  readonly save: (part: Part) => Promise<SaveResult>;
  // Somebody talked over the saved answer that began at this time.
  readonly interrupt: (at: string) => Promise<SaveResult>;
  // Nothing is saved any more. retired still tells about a clear, for as long as the companion or
  // its provider's process may hold the text.
  readonly end: () => void;
  // Nothing holds the text any more.
  readonly release: () => void;
};

type Held = {
  readonly owner: MemoryOwner;
  readonly revision: string;
  readonly retire: (reason: RetiredReason) => void;
};

// The memory of the conversations one companion holds, at most one per paired device. It keeps
// no remembered text itself: each save reads the file again. Opening, saving and checking run one
// after another, in the order they were asked for.
export const createConversationMemory = ({
  files,
  owns,
  hides = () => [],
  isOutdated = () => false,
  whyOutdated,
  log = quietLog,
  now = () => new Date(),
}: {
  readonly files: MemoryFiles;
  // Whether this pairing and account are verified right now. Asked at each open, save and check.
  readonly owns: (owner: MemoryOwner) => boolean;
  // A conversation begins, and this is what it may not know. It stays in the file.
  readonly hides?: (owner: MemoryOwner) => readonly Stretch[];
  // Whether the running one began before that and still knows it. Asked at each check.
  readonly isOutdated?: (owner: MemoryOwner) => boolean;
  readonly whyOutdated?: Phrase;
  readonly log?: V2Log;
  readonly now?: () => Date;
}) => {
  const held = new Map<string, Held>();
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const result = queue.then(work);
    queue = result.catch(() => undefined);
    return result;
  };

  const without = (problem: NonNullable<MemoryConversation["problem"]>): MemoryConversation => {
    log("memory-unavailable", { reason: problem });
    return {
      state: "unavailable",
      problem,
      retired: new AbortController().signal,
      look: () => undefined,
      save: async () => ({ saved: false, reason: "unavailable" }),
      interrupt: async () => ({ saved: false, reason: "unavailable" }),
      end: () => undefined,
      release: () => undefined,
    };
  };

  // Call it once the provider account is verified and before the provider session starts. A
  // second one for the same device replaces the first.
  const open = (owner: MemoryOwner) =>
    inTurn(async (): Promise<MemoryConversation> => {
      held.get(owner.deviceId)?.retire("replaced");
      if (!owns(owner)) return without("owner-unverified");
      const problem = await files.prepare(owner);
      if (problem) return without(problem);
      const loaded = await files.load(owner);
      if (!loaded.ok) return without(loaded.problem);

      const { revision } = loaded;
      const record = hides(owner).reduce(
        (left, stretch) => left && leaveOut(left, stretch),
        loaded.record,
      );
      const conversation = { id: randomUUID(), startedAt: now().toISOString() };
      const retirement = new AbortController();
      const { signal } = retirement;
      let ended = false;
      const release = () => {
        if (held.get(owner.deviceId) === mine) held.delete(owner.deviceId);
      };
      const mine: Held = {
        owner,
        revision,
        retire: (reason) => {
          release();
          if (signal.aborted) return;
          log("memory-retired", { reason });
          retirement.abort(reason);
        },
      };
      held.set(owner.deviceId, mine);
      log("memory-opened", {
        state: record ? "continued" : "fresh",
        parts: record?.latest.parts.length ?? 0,
        notes: record?.older.notes.length ?? 0,
      });

      const refused = (reason: (SaveResult & { saved: false })["reason"]): SaveResult => {
        log("memory-not-saved", { reason });
        return { saved: false, reason };
      };

      const store = async (
        change: (record: MemoryRecord | undefined) => MemoryRecord | undefined,
        unchanged: "empty" | "gone",
      ): Promise<SaveResult> => {
        if (!signal.aborted && !owns(owner)) mine.retire("owner-changed");
        if (signal.aborted) return refused(signal.reason as RetiredReason);
        const before = await files.load(owner);
        if (!before.ok) return refused("unavailable");
        if (before.revision !== revision) {
          mine.retire("cleared");
          return refused("cleared");
        }
        const next = change(before.record);
        if (!next || next === before.record) return refused(unchanged);
        const outcome = await files.save(owner, revision, next);
        if (outcome === "cleared") mine.retire("cleared");
        if (outcome !== "saved") return refused(outcome);
        log("memory-saved", {
          parts: next.latest.parts.length,
          notes: next.older.notes.length,
        });
        return { saved: true };
      };

      const refusal = () =>
        signal.aborted
          ? refused(signal.reason as RetiredReason)
          : ended
            ? refused("ended")
            : undefined;

      return {
        state: record ? "continued" : "fresh",
        ...(record ? { context: { latest: record.latest, older: record.older } } : {}),
        retired: signal,
        ...(whyOutdated ? { whyOutdated } : {}),
        look: () => {
          if (isOutdated(owner)) mine.retire("outdated");
        },
        // What was asked for before the end still counts; what comes later doesn't.
        save: async (part) =>
          refusal() ?? inTurn(() => store((saved) => addPart(saved, conversation, part), "empty")),
        interrupt: async (at) =>
          refusal() ??
          inTurn(() => store((saved) => interruptPart(saved, conversation.id, at), "gone")),
        end: () => {
          ended = true;
        },
        release: () => {
          ended = true;
          release();
        },
      };
    });

  // Finds clears by the desktop, lost owners and outdated texts between saves. Call it with the companion's
  // pairing check, about once a second, and before an opened context goes to a provider.
  const check = () =>
    inTurn(async () => {
      for (const { owner, revision, retire } of held.values()) {
        if (!owns(owner)) retire("owner-changed");
        else if ((await files.revision(owner).catch(() => undefined)) !== revision)
          retire("cleared");
        else if (isOutdated(owner)) retire("outdated");
      }
    });

  return { open, check };
};

export type ConversationMemory = ReturnType<typeof createConversationMemory>;
