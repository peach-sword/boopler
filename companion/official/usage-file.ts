import { join } from "node:path";

// Where a profile's usage record is and how its records are named. The desktop host reads the
// record with these. Only usage-store.ts writes it.
export const usageFileName = "usage.json";
export const usageFile = (profileDir: string) => join(profileDir, usageFileName);

// One local record per profile folder, which belongs to one person on this
// computer. Provider IDs keep the live route apart from the offline fixture.
export const usageProfile = "local";
export const liveUsageProvider = "openai-realtime";
export const fixtureUsageProvider = "fixture-realtime";
// GPT-Live sessions, billed by their time, and the work their conversations had done elsewhere.
export const liveSessionProvider = "openai-live";
export const fixtureSessionProvider = "fixture-live";
export type SessionProvider = typeof liveSessionProvider | typeof fixtureSessionProvider;
// Names the work that OpenAI started by itself, which nobody set a limit for.
export const foreignWorkPrefix = "openai:";
