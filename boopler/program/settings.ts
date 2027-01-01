import { join } from "node:path";

import { readPrivateJson } from "../../shared/private-file.ts";
import { isInactivitySeconds } from "../../shared/v3-protocol.ts";
import {
  ais,
  howCareful,
  languages,
  limits,
  ownVoice,
  quieterSteps,
  voices,
  type Ai,
  type Language,
  type Settings,
  type VoicesOf,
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

const voicesOf = (of: VoicesOf, hasOwn: boolean): readonly string[] =>
  hasOwn && of === "computer" ? [ownVoice, ...voices[of]] : voices[of];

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
  /** Which voice somebody has picked of each kind. A name that isn't in the list any more doesn't count. */
  let chosen: Partial<Record<VoicesOf, string>> = {};
  let given = Object(saved?.voices) as Record<string, unknown>;
  for (let of of ["openai", "computer"] as const)
    if (typeof given[of] === "string") chosen[of] = given[of];
  /** Optional local voice file (`.safetensors`, relative to `folder` or absolute). The page only shows its name. */
  let voice =
    typeof saved?.voice === "string" && saved.voice.trim() ? saved.voice.trim() : undefined;
  let { done, save } = createSavedFile(
    file,
    () => ({
      version: 1,
      ai,
      shownIn,
      untrained,
      voices: chosen,
      ...(voice ? { voice } : {}),
      ...settings,
    }),
    onProblem,
  );

  return {
    all: () => settings,
    voiceFile: () => voice,
    /** `hasOwn` says whether somebody has a voice file of their own on this computer. Until they pick another one, that's the one. */
    voice(of: VoicesOf, hasOwn = false) {
      let all = voicesOf(of, hasOwn);
      return oneOf(all, chosen[of]) ?? all[0]!;
    },
    /** Returns whether there is such a voice. */
    chooseVoice(of: VoicesOf, name: string, hasOwn = false) {
      if (!Object.hasOwn(voices, of) || !voicesOf(of, hasOwn).includes(name)) return false;
      chosen = { ...chosen, [of]: name };
      save();
      onChange();
      return true;
    },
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
