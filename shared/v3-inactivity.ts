import type { MonotonicClock } from "./clock.ts";

// What a stretch of Boopler's speech belongs to. An answer and speech about its work hold the time:
// whatever Boopler answers was meant for it. Everything else pauses it.
export type SpeechSource =
  | { readonly kind: "answer"; readonly utterance: number }
  | { readonly kind: "work" }
  | { readonly kind: "other" };

export const inactivityTimes = {
  warningMs: 5_000,
  quietMs: 2_000,
  // It stays open for so long after somebody's last words, so an answer can begin before the warning.
  answerMs: 8_000,
  // Talk that Boopler doesn't answer keeps it open for so much longer at most.
  talkMs: 30_000,
  // Silence after standalone thanks ("Danke" / "Thanks") quietly closes the conversation.
  thanksMs: 8_000,
} as const;

export type InactivityOptions = {
  readonly clock: MonotonicClock;
  readonly seconds: number;
  readonly warn: (warningId: number, remainingMs: number) => void;
  readonly reset: (warningId: number) => void;
  readonly end: () => void;
};

type Speech = {
  readonly source: SpeechSource;
  unplayed: number;
  lastAckAt: number;
  lastAudibleAckAt: number;
  lastSoundAt: number;
};

type Mode = "running" | "held" | "paused";

const speechKey = (source: SpeechSource) =>
  source.kind === "answer" ? `answer:${source.utterance}` : source.kind;

// Section 6 of the protocol. Every call is one entry of the companion's ordered queue, so whatever
// came first decides.
export const createInactivityTimer = ({ clock, seconds, warn, reset, end }: InactivityOptions) => {
  const full = seconds * 1_000;
  const thanksDelay = Math.min(full, inactivityTimes.thanksMs);
  // Answers that were played to their end. Whatever Boopler says later without new words from the
  // room, such as a "Mhm", is no answer any more, whatever utterance it's reported for.
  const answered = new Set<number>();
  const speeches = new Map<string, Speech>();
  const work = new Set<string>();
  let wordsAt = Number.NEGATIVE_INFINITY;
  let mode: Mode = "running";
  let restartAt = clock.now();
  let restartAudibleAt = restartAt;
  let deadline = restartAt + full;
  let normalDeadline = deadline;
  let remaining = full;
  let normalRemaining = full;
  let afterThanks = false;
  let warningId = 0;
  let warned = false;
  let extended = false;
  let stopped = false;
  let cancelTick: (() => void) | undefined;
  let cancelQuiet: (() => void) | undefined;

  const holds = ({ source }: Speech) =>
    source.kind === "work" || (source.kind === "answer" && !answered.has(source.utterance));

  const withdrawWarning = () => {
    if (!warned) return;
    warned = false;
    reset(warningId);
  };

  const finish = () => {
    if (stopped) return;
    stop();
    end();
  };

  const tick = () => {
    cancelTick?.();
    cancelTick = undefined;
    if (stopped || mode !== "running") return;
    // Somebody who is still talking gets the time to finish and to hear an answer begin.
    const answerDue = Math.min(
      wordsAt + inactivityTimes.answerMs,
      deadline + inactivityTimes.talkMs,
    );
    const left = (afterThanks ? deadline : Math.max(deadline, answerDue)) - clock.now();
    if (afterThanks) {
      withdrawWarning();
      if (left > 0) {
        cancelTick = clock.schedule(left, tick);
        return;
      }
      finish();
      return;
    }
    if (left > inactivityTimes.warningMs) {
      withdrawWarning();
      cancelTick = clock.schedule(left - inactivityTimes.warningMs, tick);
      return;
    }
    if (!warned && left > 0) {
      warned = true;
      warningId += 1;
      warn(warningId, Math.round(left));
    }
    if (left > 0) {
      cancelTick = clock.schedule(left, tick);
      return;
    }
    finish();
  };

  const run = (at: number) => {
    deadline = at;
    if (!afterThanks) normalDeadline = at;
    if (deadline - clock.now() > inactivityTimes.warningMs) withdrawWarning();
    tick();
  };

  const nextMode = (): Mode => {
    const spoken = [...speeches.values()];
    if (work.size > 0 || spoken.some(holds)) return "held";
    return spoken.length > 0 ? "paused" : "running";
  };

  const update = () => {
    if (stopped) return;
    const before = mode;
    mode = nextMode();
    if (mode === before) return;
    const now = clock.now();
    if (before === "running") {
      cancelTick?.();
      withdrawWarning();
      remaining = Math.max(0, deadline - now);
      normalRemaining = Math.max(0, normalDeadline - now);
    }
    if (before === "held") {
      normalRemaining = Math.max(0, restartAt + full - now);
      normalDeadline = now + normalRemaining;
      remaining = Math.max(
        0,
        (afterThanks ? restartAudibleAt + thanksDelay : restartAt + full) - now,
      );
      extended = false;
    }
    if (mode !== "running") return;
    // After a pause there's time for a whole warning, but only once. Otherwise a model that hums
    // along every few seconds would keep the microphone open for ever.
    if (!afterThanks && before === "paused" && remaining < inactivityTimes.warningMs && !extended) {
      extended = true;
      remaining = inactivityTimes.warningMs;
    }
    if (afterThanks) normalDeadline = now + normalRemaining;
    run(now + remaining);
  };

  // A stretch is over once all of it was played and the provider has been quiet for a moment.
  const settleSpeech = () => {
    cancelQuiet?.();
    cancelQuiet = undefined;
    const now = clock.now();
    let next = Number.POSITIVE_INFINITY;
    for (const [key, speech] of speeches) {
      if (speech.unplayed > 0) continue;
      const over = speech.lastSoundAt + inactivityTimes.quietMs;
      if (over > now) {
        next = Math.min(next, over);
        continue;
      }
      speeches.delete(key);
      if (holds(speech)) {
        restartAt = Math.max(restartAt, speech.lastAckAt);
        restartAudibleAt = Math.max(restartAudibleAt, speech.lastAudibleAckAt);
      }
      if (speech.source.kind === "answer" && (afterThanks || wordsAt < speech.lastSoundAt))
        answered.add(speech.source.utterance);
    }
    if (Number.isFinite(next)) cancelQuiet = clock.schedule(next - now, settleSpeech);
    update();
  };

  const stop = () => {
    stopped = true;
    cancelTick?.();
    cancelQuiet?.();
  };

  tick();

  return {
    // Somebody is saying something. On its own that renews nothing.
    heard: () => {
      if (stopped) return;
      wordsAt = clock.now();
      answered.clear();
      if (afterThanks) {
        afterThanks = false;
        if (mode === "running") return run(Math.max(normalDeadline, restartAt + full));
        if (mode === "paused") remaining = Math.max(remaining, normalRemaining);
      }
      // Nobody needs the warning any more while they talk.
      if (warned) tick();
    },
    // Standalone thanks: once Boopler finishes any brief reply, quietly end after thanksMs of silence.
    thanks: () => {
      if (stopped) return;
      const now = clock.now();
      if (!afterThanks) {
        normalDeadline = deadline;
        normalRemaining = remaining;
      }
      afterThanks = true;
      if (mode === "running") {
        withdrawWarning();
        run(now + thanksDelay);
      } else if (mode === "paused") {
        remaining = Math.min(remaining, thanksDelay);
      }
    },
    // One frame of Boopler's speech was queued. Silence inside it counts as part of it.
    speaking: (source: SpeechSource, audible: boolean) => {
      if (stopped) return;
      const key = speechKey(source);
      const now = clock.now();
      const speech = speeches.get(key);
      if (speech) {
        speech.unplayed += 1;
        if (audible) speech.lastSoundAt = now;
      } else {
        if (!audible) return;
        speeches.set(key, {
          source,
          unplayed: 1,
          lastAckAt: now,
          lastAudibleAckAt: now,
          lastSoundAt: now,
        });
      }
      update();
    },
    // That many frames of this speech were played, or thrown away by an interruption.
    played: (source: SpeechSource, frames = 1, audible = true) => {
      const speech = speeches.get(speechKey(source));
      if (stopped || !speech) return;
      speech.unplayed = Math.max(0, speech.unplayed - frames);
      const now = clock.now();
      speech.lastAckAt = now;
      if (audible) speech.lastAudibleAckAt = now;
      settleSpeech();
    },
    work: (id: string, running: boolean) => {
      if (stopped || work.has(id) === running) return;
      if (running) work.add(id);
      else {
        work.delete(id);
        restartAt = clock.now();
        restartAudibleAt = restartAt;
      }
      update();
    },
    idle: () => mode === "running" && clock.now() - wordsAt > inactivityTimes.answerMs,
    mode: () => mode,
    remainingMs: () =>
      mode === "running" ? Math.max(0, deadline - clock.now()) : Math.max(0, remaining),
    stop,
  };
};

export type InactivityTimer = ReturnType<typeof createInactivityTimer>;
