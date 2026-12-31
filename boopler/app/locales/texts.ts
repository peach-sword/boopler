import type { Language } from "../state.ts";
import { de } from "./de.ts";
import { en, type Texts } from "./en.ts";

export type { Texts };
export const texts: Record<Language, Texts> = { en, de };
