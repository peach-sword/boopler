import { join } from "node:path";

import { readPrivateJson } from "../../shared/private-file.ts";
import { isInactivitySeconds } from "../../shared/v3-protocol.ts";
import {
  ais,
  howCareful,
  languages,
  limits,
  quieterSteps,
  type Ai,
  type Language,
  type Settings,
} from "../app/state.ts";
import { createSavedFile } from "./saved-file.ts";

const first: Settings = {
  offAfterSeconds: 30,
  quieterDb: 0,
  howCareful: "careful",
  instructions: "",
  language: null,
  theme: null,
};

const oneOf = <Value>(all: readonly Value[], value: unknown) => all.find((one) => one === value);

/** Only what is a real setting with a value that it can have. */
export function checkSettings(value: unknown): Partial<Settings> {
  if (typeof value !== "object" || value === null) return {};
  let given = value as Record<string, unknown>;
  let quieterDb = oneOf(quieterSteps, given.quieterDb);
  let careful = oneOf(howCareful, given.howCareful);
  return {
    ...(isInactivitySeconds(given.offAfterSeconds)
      ? { offAfterSeconds: given.offAfterSeconds }
      : {}),
    ...(quieterDb === undefined ? {} : { quieterDb }),
    ...(careful === undefined ? {} : { howCareful: careful }),
    ...(typeof given.instructions === "string"
      ? { instructions: given.instructions.slice(0, limits.instructions) }
      : {}),
    ...("language" in given ? { language: oneOf(languages, given.language) ?? null } : {}),
    ...("theme" in given ? { theme: oneOf(["light", "dark"] as const, given.theme) ?? null } : {}),
  };
}

export async function openSettings(
  folder: string,
  onChange: () => void,
  onProblem: (error: unknown) => void,
) {
  let file = join(folder, "settings.json");
  let saved = await readPrivateJson(file);
  let settings: Settings = { ...first, ...checkSettings(saved) };
  let ai: Ai = oneOf(ais, saved?.ai) ?? "practice";
  /** The accounts whose AI doesn't train, as somebody has said. They're called the same as in `text-ais.ts`. */
  let untrained = [saved?.untrained ?? []].flat().filter((one) => typeof one === "string");
  /** The language of the page when somebody last opened it. */
  let shownIn: Language = oneOf(languages, saved?.shownIn) ?? "en";
  /** Optional local voice file (`.safetensors`, relative to `folder` or absolute); never shown on the page. */
  let voice =
    typeof saved?.voice === "string" && saved.voice.trim() ? saved.voice.trim() : undefined;
  let { done, save } = createSavedFile(
    file,
    () => ({ version: 1, ai, shownIn, untrained, ...(voice ? { voice } : {}), ...settings }),
    onProblem,
  );

  return {
    all: () => settings,
    voice: () => voice,
    isUntrained: (account: string) => untrained.includes(account),
    sayUntrained(account: string) {
      if (!untrained.includes(account)) untrained = [...untrained, account];
      save();
    },
    ai: () => ai,
    /** For what the program itself has to say. Most people never pick one, so it's the one that they see on the page. */
    language: () => settings.language ?? shownIn,
    /** Returns whether that's a new one. */
    show(language: Language) {
      if (language === shownIn) return false;
      shownIn = language;
      save();
      return true;
    },
    set(changes: Partial<Settings>) {
      settings = { ...settings, ...changes };
      save();
      onChange();
    },
    runOn(next: Ai) {
      ai = next;
      save();
      onChange();
    },
    saved: done,
  };
}
