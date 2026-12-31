import type { Language } from "../../app/state.ts";
import { de } from "./de.ts";
import { en, type PhoneTexts } from "./en.ts";

export const texts: Record<Language, PhoneTexts> = { en, de };
