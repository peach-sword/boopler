import {
  ConversationError,
  type ConversationEngine,
  type VoiceConnection,
} from "../../shared/v3-engine.ts";
import type { FailureCode } from "../../shared/v3-protocol.ts";
import type { PuckLight } from "../../shared/puck-light.ts";

export interface Watcher {
  /** Without a yes, a conversation doesn't even begin. */
  mayTalk(boopler: string): boolean;
  light(boopler: string, light: PuckLight, meta?: { wasOpened?: boolean }): void;
  /** Tells which Boopler a conversation belongs to, before anything is said in it. */
  begins(boopler: string, conversation: string): void;
  /** Somebody said goodbye, so the conversation ends after his answer. */
  goodbye(conversation: string): void;
  ends(conversation: string): void;
  failed(boopler: string, code: FailureCode): void;
}

/**
 * A thin layer around the voice, which tells what every ring shows. The phone and the real one follow the same rule: his second color from
 * the press on, and the first one as soon as the voice hears the microphone. When he's thinking, the session says so.
 *
 * It asks for the voice again at the start of each conversation, so people can change the AI while he is connected.
 */
export function watched(voice: () => ConversationEngine, watcher: Watcher) {
  /** How to end what each one is talking about right now. */
  let running = new Map<string, () => void>();

  const engine: ConversationEngine = (identity) => {
    let boopler = identity.deviceId;
    let current: VoiceConnection | undefined;

    return {
      open(ids, events) {
        if (!watcher.mayTalk(boopler))
          throw new ConversationError("internal", "nobody has said yet whether it's the right one");
        watcher.begins(boopler, ids.conversationId);
        watcher.light(boopler, "connecting");
        let conversation;
        try {
          current = voice()(identity);
          conversation = current.open(ids, {
            ...events,
            goodbye: () => {
              watcher.goodbye(ids.conversationId);
              events.goodbye();
            },
            failed: (code) => {
              watcher.failed(boopler, code);
              events.failed(code);
            },
          });
        } catch (error) {
          watcher.light(boopler, "off");
          watcher.ends(ids.conversationId);
          throw error;
        }
        let isOpened = false;
        conversation.opened.then(
          () => {
            isOpened = true;
          },
          (error: unknown) => {
            if (error instanceof ConversationError) watcher.failed(boopler, error.code);
          },
        );
        running.set(boopler, () => events.failed("internal"));
        let isHeard = false;
        return {
          ...conversation,
          appendAudio(pcm16) {
            if (!isHeard) watcher.light(boopler, "listening");
            isHeard = true;
            return conversation.appendAudio(pcm16);
          },
          async close() {
            running.delete(boopler);
            watcher.light(boopler, "off", { wasOpened: isOpened || isHeard });
            let receipt = await conversation.close();
            watcher.ends(ids.conversationId);
            return receipt;
          },
        };
      },
      close: async () => {
        await current?.close();
      },
    };
  };

  return {
    engine,
    /** Ends his conversation at once, because he may not talk any more. */
    hangUp: (boopler: string) => running.get(boopler)?.(),
  };
}
