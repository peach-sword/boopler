import { turnFailureStatus } from "../../shared/protocol.ts";
import type { TurnWords } from "../../shared/turn-words.ts";

export type ProviderFailure = "unavailable" | "key-rejected" | "usage-exhausted";

export type ProviderNote = (code: string, fields?: Record<string, number | string>) => void;

export type Question = {
  readonly wav: Uint8Array;
  readonly audioMs: number;
};

export type AudioTurnResult = (
  | {
      readonly kind: "answer";
      readonly wav: Uint8Array;
      readonly connection: number;
      readonly connectMs: number;
      readonly answerMs: number;
    }
  | { readonly kind: "failed"; readonly failure: ProviderFailure; readonly connection: number }
  | { readonly kind: "cancelled"; readonly connection: number }
) & { readonly words?: Promise<TurnWords> };

export type AudioTurnProvider = {
  readonly name: string;
  readonly answer: (
    question: Question,
    signal: AbortSignal,
    note: ProviderNote,
  ) => Promise<AudioTurnResult>;
};

export const providerFailureStatus: Readonly<Record<ProviderFailure, number>> = {
  unavailable: turnFailureStatus.providerUnavailable,
  "key-rejected": turnFailureStatus.providerKeyRejected,
  "usage-exhausted": turnFailureStatus.providerUsageExhausted,
};

export const providerFailureCode: Readonly<Record<ProviderFailure, string>> = {
  unavailable: "provider-unavailable",
  "key-rejected": "provider-key-rejected",
  "usage-exhausted": "provider-usage-exhausted",
};
