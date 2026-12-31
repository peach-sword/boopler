import { createHash } from "node:crypto";

// The project key as an opaque ID: what this edition's links and connectors
// belong to. It holds nothing of the key itself.
export const officialAccount = (key: string) =>
  `openai-project:${createHash("sha256").update(key).digest("hex").slice(0, 16)}`;

// The offline provider's stand-in key.
export const fixtureKey = "sk-fixture-offline-only";
