import { puckLightOf, type PuckLight } from "./puck-light.ts";

type LogEvent = {
  readonly event?: unknown;
  readonly socket?: unknown;
  readonly generation?: unknown;
  readonly turn?: unknown;
  readonly isThinking?: unknown;
};

export type ConversationLight = {
  readonly observe: (event: LogEvent) => void;
  // The companion stopped, so nothing it said before counts any more.
  readonly clear: () => void;
};

// Follows the ring of the button that talks now, from what a running companion logs. A conversation
// belongs to its socket and generation, so an older one's late events change nothing.
export const createConversationLight = (onLight: (light: PuckLight) => void): ConversationLight => {
  const conversations = new Map<
    unknown,
    { readonly generation: unknown; isHeard: boolean; isThinking: boolean }
  >();
  const pending = new Set<string>();
  let shown: PuckLight = "off";

  const show = () => {
    const newest = [...conversations.values()].at(-1);
    const next = puckLightOf(
      newest
        ? {
            mode: "live",
            isActive: true,
            isHeard: newest.isHeard,
            isThinking: newest.isThinking,
          }
        : { mode: "turns", isAnswerPending: pending.size > 0 },
    );
    if (next === shown) return;
    shown = next;
    onLight(next);
  };

  const change = ({ event, socket, generation, turn, isThinking }: LogEvent) => {
    const conversation = conversations.get(socket);
    const isCurrent = conversation !== undefined && conversation.generation === generation;
    switch (event) {
      case "v3-start":
        conversations.delete(socket);
        return void conversations.set(socket, { generation, isHeard: false, isThinking: false });
      case "v3-listening":
        if (isCurrent) conversation.isHeard = true;
        return;
      case "v3-thinking":
        if (isCurrent && typeof isThinking === "boolean") conversation.isThinking = isThinking;
        return;
      case "v3-ended":
        if (isCurrent) conversations.delete(socket);
        return;
      case "v3-close":
        return void conversations.delete(socket);
      case "v2-turn-commit":
        return void pending.add(`v2:${String(socket)}`);
      case "v2-turn-reply":
      case "v2-turn-done":
      case "v2-session-closed":
        return void pending.delete(`v2:${String(socket)}`);
      case "v2-socket-closed":
        conversations.delete(socket);
        return void pending.delete(`v2:${String(socket)}`);
      case "v1-turn-start":
        return void pending.add(`v1:${String(turn)}`);
      case "v1-turn-done":
        return void pending.delete(`v1:${String(turn)}`);
    }
  };

  return {
    observe: (event) => {
      change(event);
      show();
    },
    clear: () => {
      conversations.clear();
      pending.clear();
      show();
    },
  };
};
