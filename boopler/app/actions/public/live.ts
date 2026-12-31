import { livePath, routes } from "../../routes.ts";
import type { Action, Answer, Boopler, State } from "../../state.ts";

type Message = { start: string; state: State } | { change: Partial<State> };

export interface LiveOptions {
  onChange(change: Partial<State>): void;
  /** Whether the program is there. */
  onConnection(isThere: boolean): void;
  signal: AbortSignal;
}

const soonMs = 300;
const latestMs = 3_000;

/** Hears from the program whatever changes. When the program was away, it waits for it. */
export function listen({ onChange, onConnection, signal }: LiveOptions) {
  let start: string | undefined;
  let waitMs = soonMs;
  let socket: WebSocket | undefined;

  function connect() {
    if (signal.aborted) return;
    socket = new WebSocket(livePath);
    socket.addEventListener("message", ({ data }: MessageEvent<string>) => {
      let message = JSON.parse(data) as Message;
      if ("change" in message) return onChange(message.change);
      // The program was started again, and it can be a newer one. So its page can be, too.
      if (start && start !== message.start) return location.reload();
      start = message.start;
      waitMs = soonMs;
      onChange(message.state);
      onConnection(true);
    });
    socket.addEventListener("close", () => {
      if (signal.aborted) return;
      onConnection(false);
      setTimeout(connect, waitMs);
      waitMs = Math.min(latestMs, waitMs * 1.5);
    });
  }

  connect();
  signal.addEventListener("abort", () => socket?.close());
}

async function send(address: string, type: string, body: BodyInit): Promise<Answer> {
  try {
    let answer = await fetch(address, { method: "POST", headers: { "Content-Type": type }, body });
    return answer.ok ? ((await answer.json()) as Answer) : { ok: false, why: "failed" };
  } catch {
    return { ok: false, why: "failed" };
  }
}

/** Tells the program what somebody did here. */
export const act = (action: Action) =>
  send(routes.act.href(), "application/json", JSON.stringify(action));

/** The program doesn't know every format on every computer. The browser may know this one, such as AVIF on Linux. */
async function drawnByBrowser(picture: Blob) {
  let drawn = await createImageBitmap(picture);
  let canvas = new OffscreenCanvas(drawn.width, drawn.height);
  canvas.getContext("2d")!.drawImage(drawn, 0, 0);
  return canvas.convertToBlob({ type: "image/jpeg", quality: 0.92 });
}

/** Gives him a picture of the place where he really is. The program makes it smaller, and only keeps what one can see in it. */
export async function givePicture(id: Boopler["id"], picture: Blob): Promise<Answer> {
  const give = (one: Blob) =>
    send(routes.takePicture.href({ id }), "application/octet-stream", one);
  let answer = await give(picture);
  if (answer.ok || answer.why !== "picture-format") return answer;
  let drawn = await drawnByBrowser(picture).catch(() => undefined);
  return drawn ? give(drawn) : answer;
}
