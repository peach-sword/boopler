import { hostClock } from "./clock.ts";
import {
  createConversationClient,
  whyRefused,
  type AudioEvents,
  type AudioLink,
  type ClientSummary,
  type ClientTrace,
  type ClientView,
  type ConversationClientDeps,
} from "./v3-client.ts";
import { v3Limits, v3SessionPath, type ConversationMetrics } from "./v3-protocol.ts";

// A paired client on a desktop: the phone's own conversation logic over a real, trusted WSS
// connection, with a file or silence as its microphone and a clock instead of a loudspeaker. It
// controls no sound card.
const frameMs = 20;
const silence = new Uint8Array(v3Limits.frameBytes);
const startFrames = v3Limits.jitterMs / frameMs;

export type PairedCompanion = {
  readonly url: string;
  readonly token: string;
  readonly ca: string;
  // The name that its certificate has to carry, instead of the address in the URL.
  readonly name?: string;
};

export type HeardFrame = { readonly at: number; readonly pcm16: Uint8Array };

export type DesktopClientOptions = Pick<
  ConversationClientDeps<PairedCompanion>,
  "onReady" | "onSettings" | "status" | "onLowBatteryBlink" | "onPressed" | "refused"
> & {
  // Where it belongs. A function when that can change, such as with a new address.
  readonly companion: PairedCompanion | (() => PairedCompanion | undefined);
  readonly inactivitySeconds?: number;
  readonly captions?: boolean;
  // The next 20 ms of the microphone. Nothing means silence.
  readonly microphone?: () => Uint8Array | undefined;
  // How long the microphone takes to start after the tap. Nothing means at once.
  readonly microphoneAfterMs?: number;
  readonly onPlayed?: (frame: HeardFrame) => void;
  readonly onView?: (view: ClientView) => void;
  readonly onTrace?: (
    event: ClientTrace,
    facts?: Readonly<Record<string, number | string>>,
  ) => void;
  readonly onSound?: (kind: "warning" | "failure") => void;
  readonly onCaption?: (role: "user" | "assistant", text: string) => void;
};

const tlsOf = ({ ca, name }: PairedCompanion) => ({ ca, ...(name ? { serverName: name } : {}) });

export const openDesktopClient = ({
  companion,
  inactivitySeconds,
  captions = false,
  microphone = () => undefined,
  microphoneAfterMs = 0,
  ...on
}: DesktopClientOptions) => {
  const summaries: ClientSummary[] = [];
  const receipts: { readonly unresolvedWork: boolean; readonly metrics: ConversationMetrics }[] =
    [];
  const waiters = new Set<() => void>();
  let view: ClientView = { light: "off", phase: "off", opened: false };
  let lateMs = 0;
  const changed = () => {
    for (const wake of waiters) wake();
  };

  const openAudio = (events: AudioEvents): AudioLink => {
    let queue: { readonly sequence: number; readonly pcm16: Uint8Array }[] = [];
    let running = false;
    const from = performance.now() + microphoneAfterMs;
    let ticks = 0;
    const timer = setInterval(() => {
      if (performance.now() < from) return;
      const due = Math.floor((performance.now() - from) / frameMs);
      lateMs = Math.max(lateMs, performance.now() - from - (ticks + 1) * frameMs);
      while (ticks < due) {
        ticks += 1;
        if (!running && queue.length >= startFrames) running = true;
        const frame = running ? queue.shift() : undefined;
        if (frame) {
          on.onPlayed?.({ at: performance.now(), pcm16: frame.pcm16 });
          events.played(frame.sequence);
        } else if (queue.length === 0) running = false;
        events.heard(microphone() ?? silence);
      }
    }, frameMs / 4);
    return {
      ready: Promise.resolve(),
      play: (sequence, pcm16) => {
        queue.push({ sequence, pcm16 });
        // The tail of an answer can be shorter than the buffer it waits for.
        if (queue.length === 1)
          setTimeout(() => {
            if (queue.length > 0) running = true;
          }, v3Limits.jitterMs);
      },
      clear: () => {
        queue = [];
        running = false;
      },
      close: () => clearInterval(timer),
    };
  };

  const client = createConversationClient<PairedCompanion>({
    clock: hostClock,
    companion: () => (typeof companion === "function" ? companion() : companion),
    captions,
    connect: (to, events) => {
      const socket = new WebSocket(`${to.url.replace(/^https:/, "wss:")}${v3SessionPath}`, {
        headers: { authorization: `Bearer ${to.token}` },
        tls: tlsOf(to),
      } as unknown as string[]);
      socket.binaryType = "arraybuffer";
      socket.addEventListener("open", () => events.open());
      socket.addEventListener("message", ({ data }: MessageEvent) =>
        events.message(typeof data === "string" ? data : new Uint8Array(data as ArrayBuffer)),
      );
      socket.addEventListener("close", ({ reason }) => events.closed(reason));
      return {
        send: (message) => {
          // The other side is closing. The event that says why comes a moment later, so this isn't a lost connection.
          if (socket.readyState === WebSocket.CLOSING) return;
          if (socket.readyState !== WebSocket.OPEN) throw new Error("socket is closed");
          socket.send(message as string | Uint8Array<ArrayBuffer>);
        },
        close: () => socket.close(),
      };
    },
    probe: (to) =>
      whyRefused(async (path) => {
        const { status } = await fetch(`${to.url}${path}`, {
          headers: { authorization: `Bearer ${to.token}` },
          redirect: "error",
          signal: AbortSignal.timeout(2_000),
          tls: tlsOf(to),
        });
        return status;
      }),
    openAudio,
    ...(inactivitySeconds === undefined ? {} : { inactivitySeconds: () => inactivitySeconds }),
    onView: (next) => {
      view = next;
      on.onView?.(next);
      changed();
    },
    sound: (kind) => on.onSound?.(kind),
    caption: (role, text) => on.onCaption?.(role, text),
    trace: (event, facts) => {
      on.onTrace?.(event, facts);
      changed();
    },
    onSummary: (summary) => {
      summaries.push(summary);
      changed();
    },
    onRetired: (receipt) => {
      receipts.push(receipt);
      changed();
    },
    ...(on.onReady ? { onReady: on.onReady } : {}),
    ...(on.onSettings ? { onSettings: on.onSettings } : {}),
    ...(on.status ? { status: on.status } : {}),
    ...(on.onLowBatteryBlink ? { onLowBatteryBlink: on.onLowBatteryBlink } : {}),
    ...(on.onPressed ? { onPressed: on.onPressed } : {}),
    ...(on.refused ? { refused: on.refused } : {}),
  });

  // Resolves with whether the condition became true in time.
  const until = async (condition: () => boolean, ms: number) => {
    const deadline = performance.now() + ms;
    while (!condition()) {
      const left = deadline - performance.now();
      if (left <= 0) return false;
      await new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer);
          waiters.delete(wake);
          resolve();
        };
        const timer = setTimeout(wake, Math.min(left, 50));
        waiters.add(wake);
      });
    }
    return true;
  };

  return {
    ...client,
    view: () => view,
    summaries,
    receipts,
    until,
    // How far this process ever fell behind the clock: above a few frames the run says little.
    lateMs: () => Math.round(lateMs),
  };
};

export type DesktopClient = ReturnType<typeof openDesktopClient>;
