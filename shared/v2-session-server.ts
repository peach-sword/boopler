import type { ServerWebSocket } from "bun";

import { v3AddPath, v3PairingPath } from "./adding/messages.ts";
import type { AddingHost } from "./adding/program.ts";
import type { DeviceSettings, DeviceStatus, Show } from "./adding/steps.ts";
import { checkBind, localAddresses, type Mode } from "./listener.ts";
import {
  checkProfileDir,
  matchDevice,
  readDevices,
  type Device,
  type DeviceList,
} from "./pairing.ts";
import { maxInputBytes } from "./protocol.ts";
import { checkServerIdentity } from "./server-identity.ts";
import type { MonotonicClock } from "./clock.ts";
import { createConversationStore, type ConversationOwner } from "./v2-conversations.ts";
import { peerCloseReason, quietLog, refuseUpgrade, type V2Log } from "./v2-diagnostics.ts";
import { streamLimits, v2SessionPath, type EngineFactory } from "./v2-protocol.ts";
import { createStreamingSession } from "./v2-session.ts";
import type { ConversationEngine } from "./v3-engine.ts";
import { v3Limits, v3SessionPath } from "./v3-protocol.ts";
import type { Press, PressCount } from "./press.ts";
import { createConversationSession, type PressOutcome } from "./v3-session.ts";

type SocketData = {
  readonly device: Device;
  readonly socket: number;
  readonly version: SessionVersion;
  session?: PuckSocketSession;
};

// A Boopler that belongs to nobody yet, on /v3/add.
type GuestData = {
  readonly socket: number;
  readonly version: "add";
  guest?: ReturnType<AddingHost["join"]>;
  // When he last showed that he's still there.
  heardAt: number;
  // Who wants to know right now whether he is.
  asker?: (() => void) | undefined;
};

type PuckSocket = ServerWebSocket<SocketData>;
type GuestSocket = ServerWebSocket<GuestData>;

const isGuest = (ws: ServerWebSocket<SocketData | GuestData>): ws is GuestSocket =>
  ws.data.version === "add";

export type SessionVersion = 2 | 3;

export type PuckSocketSession = {
  readonly receive: (raw: string | Uint8Array) => void;
  // A v3 session's close resolves once its conversation is cleaned up.
  readonly close: (code: number, reason: string) => void | Promise<void>;
  readonly tellSettings?: (show?: Show | false) => void;
};

export type DeviceEvent =
  | { readonly type: "connected" }
  | { readonly type: "disconnected" }
  | { readonly type: "status"; readonly status: DeviceStatus }
  | { readonly type: "thinking"; readonly isThinking: boolean };

export const createRetirements = () => {
  const pending = new Map<string, Promise<unknown>>();
  return {
    of: (deviceId: string) => pending.get(deviceId) ?? Promise.resolve(),
    add: (deviceId: string, closing: void | Promise<void>) => {
      if (!closing) return;
      const both: Promise<unknown> = Promise.allSettled([pending.get(deviceId), closing]).then(
        () => {
          if (pending.get(deviceId) === both) pending.delete(deviceId);
        },
      );
      pending.set(deviceId, both);
    },
    all: () => Promise.allSettled(pending.values()),
  };
};

// A peer's close leaves the socket closed, and a reserved code such as 1006 can't be sent back.
export const closeOpen = (ws: ServerWebSocket<unknown>, code: number, reason: string) => {
  if (ws.readyState === 0 || ws.readyState === 1) ws.close(code, reason);
};

export type V2ServerOptions = {
  readonly mode: Mode;
  readonly bind: string;
  readonly port: number;
  readonly profileDir: string;
  // Serves the older question turns on the v2 path. Without it an older app is told there that it
  // needs an update.
  readonly createEngine?: EngineFactory;
  // Serves continuous conversations on the v3 path. Without it that path doesn't exist here, which
  // tells a v3 phone that this companion needs an update.
  readonly createConversation?: ConversationEngine;
  // Who is paired. Without it, that's what devices.json says.
  readonly readList?: () => Promise<DeviceList>;
  // Lets people add a Boopler by pressing it. Without it, /v3/add doesn't exist here.
  readonly adding?: AddingHost;
  // What a device is told when it connects, and again after tellSettings().
  readonly settingsOf?: (deviceId: string) => DeviceSettings | undefined;
  readonly onDevice?: (deviceId: string, event: DeviceEvent) => void;
  // Somebody has pressed a device twice, three times or for long. Without it, no device sends that here.
  readonly onPress?: (deviceId: string, press: Press) => Promise<PressOutcome>;
  // What its ring counts while it isn't clear yet what somebody presses. Then nothing any more.
  readonly onCount?: (deviceId: string, count: PressCount | undefined) => void;
  // Takes a device off the list, because it said with its own secret that it's gone. Without it,
  // /v3/pairing doesn't exist here.
  readonly remove?: (deviceId: string) => Promise<unknown>;
  // Those that somebody has removed here. They have to hear it, because then they forget everything, the Wi-Fi as well.
  readonly leaving?: {
    readonly has: (authorization: string) => boolean;
    // Somebody was refused. If it's one of those, it's there right now. An older one doesn't ask why.
    readonly refused: (authorization: string) => void;
    // It's gone. False if nobody has removed it here.
    readonly left: (authorization: string) => boolean;
  };
  readonly pairedDeviceId?: string;
  readonly legacyFetch?: (request: Request) => Response | Promise<Response>;
  readonly log?: V2Log;
  readonly idleTimeoutSeconds?: number;
  readonly clock?: MonotonicClock;
  readonly revision?: string;
};

const pairingPollMs = 1_000;
// A Boopler that waits says nothing by himself. The page shows how many are there, so one that's gone has
// to be noticed.
const guestPingMs = 5_000;
const guestGoneMs = 12_000;
// An answer carries the same words back. So one to an earlier ping doesn't count.
const stillThere = "still there?";

export const startV2Server = async ({
  mode,
  bind,
  port,
  profileDir,
  pairedDeviceId,
  createEngine,
  createConversation,
  readList,
  adding,
  settingsOf,
  onDevice,
  onPress,
  onCount,
  remove,
  leaving,
  legacyFetch,
  log = quietLog,
  idleTimeoutSeconds,
  clock,
  revision,
}: V2ServerOptions) => {
  const bindProblem = checkBind(mode, bind, localAddresses());
  if (bindProblem) throw new Error(bindProblem);
  const paths = await checkProfileDir(profileDir);
  await checkServerIdentity(paths, bind, new Date());

  const eligible = (devices: DeviceList) =>
    pairedDeviceId === undefined ? devices : devices.filter(({ id }) => id === pairedDeviceId);

  const read = readList ?? (() => readDevices(paths));
  let devices = eligible(await read());
  let stopping = false;
  let refreshing: Promise<{ devices: number; cancelled: number }> | undefined;
  let socketCount = 0;
  const sockets = new Map<string, PuckSocket>();
  const retirements = createRetirements();
  const conversations = createConversationStore({
    ...(createEngine?.providerIdentity ? { provider: createEngine.providerIdentity } : {}),
    ...(clock ? { clock } : {}),
    log,
  });

  const matches = (device: Pick<Device, "id" | "credentialSha256">) =>
    devices.some(
      ({ id, credentialSha256 }) =>
        id === device.id && credentialSha256 === device.credentialSha256,
    );

  const forgetSocket = (ws: PuckSocket) => {
    const { id } = ws.data.device;
    if (sockets.get(id) !== ws) return;
    sockets.delete(id);
    onDevice?.(id, { type: "disconnected" });
  };

  const retire = (ws: PuckSocket, code: number, reason: string) => {
    forgetSocket(ws);
    if (ws.data.session) retirements.add(ws.data.device.id, ws.data.session.close(code, reason));
    else closeOpen(ws, code, reason);
  };

  const reloadDevices = () => {
    refreshing ??= (async () => {
      const next = await read().catch(() => undefined);
      devices = eligible(next ?? []);
      conversations.keepPairings(({ deviceId, credential }) =>
        matches({ id: deviceId, credentialSha256: credential }),
      );
      let cancelled = 0;
      for (const ws of sockets.values()) {
        if (!matches(ws.data.device)) {
          retire(ws, 1008, "pairing-revoked");
          cancelled += 1;
        }
      }
      if (!next) throw new Error("pairing-unreadable");
      return { devices: devices.length, cancelled };
    })().finally(() => {
      refreshing = undefined;
    });
    return refreshing;
  };

  const guests = new Set<GuestSocket>();
  const openGuest = (ws: GuestSocket) => {
    const guest = stopping
      ? undefined
      : adding?.join({
          json: (message) => void ws.sendText(JSON.stringify(message)),
          close: (code, reason) => closeOpen(ws, code, reason),
          ask: (answered) => {
            ws.data.asker = answered;
            ws.ping(stillThere);
          },
        });
    if (!guest) return ws.close(1013, "busy");
    ws.data.guest = guest;
    guests.add(ws);
  };
  const guestLeft = (ws: GuestSocket, reason: string) => {
    guests.delete(ws);
    ws.data.guest?.left(reason);
  };

  const openSession = (ws: PuckSocket) => {
    const { socket } = ws.data;
    if (stopping || !matches(ws.data.device)) {
      log("v2-socket-refused", { socket, reason: stopping ? "shutdown" : "pairing-revoked" });
      ws.close(1008, "pairing-revoked");
      return;
    }
    const id = ws.data.device.id;
    if (ws.data.version === 2 && !createEngine) {
      log("v2-socket-refused", { socket, device: id, reason: "update-required" });
      ws.sendText(JSON.stringify({ type: "error", code: "update-required" }));
      ws.close(1008, "update-required");
      return;
    }
    const previous = sockets.get(id);
    if (!previous && sockets.size >= streamLimits.maxSessions) {
      log("v2-socket-refused", { socket, reason: "busy" });
      ws.close(1013, "busy");
      return;
    }
    // The new one is there before the old one goes, so nobody sees him leave in between.
    sockets.set(id, ws);
    if (previous) retire(previous, 1000, "superseded");
    log("v2-socket-open", { socket, device: id });
    // In a conversation, sound may wait for the Wi-Fi: -1 means that it does, 0 that the queue is full.
    const isSent = (bytes: number) => (ws.data.version === 3 ? bytes !== 0 : bytes > 0);
    const transport = {
      json: (message: unknown) => isSent(ws.sendText(JSON.stringify(message))),
      binary: (frame: Uint8Array) => isSent(ws.sendBinary(frame)),
      close: (code: number, reason: string) => {
        forgetSocket(ws);
        closeOpen(ws, code, reason);
      },
    };
    if (!previous) onDevice?.(id, { type: "connected" });
    if (ws.data.version === 3 && createConversation) {
      ws.data.session = createConversationSession({
        deviceId: id,
        credential: ws.data.device.credentialSha256,
        engine: createConversation,
        transport,
        log,
        socket,
        previous: retirements.of(id),
        ...(revision === undefined ? {} : { revision }),
        ...(clock ? { clock } : {}),
        ...(settingsOf ? { settings: () => settingsOf(id) } : {}),
        ...(onPress ? { onPress: (press) => onPress(id, press) } : {}),
        ...(onCount ? { onCount: (count) => onCount(id, count) } : {}),
        ...(onDevice
          ? {
              onStatus: (status) => onDevice(id, { type: "status", status }),
              onThinking: (isThinking) => onDevice(id, { type: "thinking", isThinking }),
            }
          : {}),
      });
      return;
    }
    if (!createEngine) return;
    ws.data.session = createStreamingSession(id, createEngine, transport, {
      log,
      socket,
      ...(revision === undefined ? {} : { revision }),
      openConversation: (reference) =>
        conversations.open(
          { deviceId: id, credential: ws.data.device.credentialSha256 },
          reference,
        ),
    });
  };

  // Somebody who was just pressed comes back with his new secret. Only now he goes into the list.
  const claim = async (authorization: string) => {
    if (!(await adding?.claim(authorization))) return undefined;
    await reloadDevices();
    return matchDevice(devices, authorization);
  };

  // He belongs to nobody from now on. Only his own secret can say that, because everybody can read his number.
  const leave = async (request: Request, take: NonNullable<typeof remove>) => {
    const authorization = request.headers.get("authorization");
    if (!authorization?.startsWith("Bearer ")) return refuseUpgrade(log, "auth-missing", 401);
    try {
      await reloadDevices();
      const device = matchDevice(devices, authorization);
      if (device) {
        await take(device.id);
        await reloadDevices();
      } else if (!leaving?.left(authorization)) return refuseUpgrade(log, "auth-invalid", 401);
      log("v3-device-left", device ? { device: device.id } : {});
      return new Response(null, { status: 204 });
    } catch {
      return refuseUpgrade(log, "pairing-unavailable", 503, { "retry-after": "1" });
    }
  };

  // Whoever was refused asks why.
  const explain = async (request: Request, those: NonNullable<typeof leaving>) => {
    const authorization = request.headers.get("authorization");
    if (!authorization?.startsWith("Bearer ")) return refuseUpgrade(log, "auth-missing", 401);
    if (!(await reloadDevices().catch(() => undefined)))
      return refuseUpgrade(log, "pairing-unavailable", 503, { "retry-after": "1" });
    if (matchDevice(devices, authorization)) return new Response(null, { status: 204 });
    return those.has(authorization)
      ? refuseUpgrade(log, "removed", 410)
      : refuseUpgrade(log, "auth-invalid", 401);
  };

  const server = Bun.serve<SocketData | GuestData>({
    hostname: bind,
    port,
    tls: { cert: Bun.file(paths.cert), key: Bun.file(paths.key) },
    maxRequestBodySize: legacyFetch ? maxInputBytes : streamLimits.maxMessageBytes,
    ...(idleTimeoutSeconds === undefined ? {} : { idleTimeout: idleTimeoutSeconds }),
    fetch: async (request, srv) => {
      const url = new URL(request.url);
      if (adding && url.pathname === v3AddPath) {
        // A Boopler is no web page, and a web page has no business here.
        if (request.method !== "GET" || url.search || request.headers.has("origin"))
          return refuseUpgrade(log, "not-get", 400);
        if (stopping) return refuseUpgrade(log, "shutdown", 503, { "retry-after": "1" });
        socketCount += 1;
        const data = { socket: socketCount, version: "add" as const, heardAt: performance.now() };
        return srv.upgrade(request, { data })
          ? undefined
          : refuseUpgrade(log, "upgrade-failed", 426);
      }
      if (remove && url.pathname === v3PairingPath && request.method === "DELETE")
        return leave(request, remove);
      if (leaving && url.pathname === v3PairingPath && request.method === "GET")
        return explain(request, leaving);
      const version: SessionVersion | undefined =
        url.pathname === v2SessionPath
          ? 2
          : createConversation && url.pathname === v3SessionPath
            ? 3
            : undefined;
      if (version === undefined)
        return legacyFetch ? legacyFetch(request) : new Response(null, { status: 404 });
      if (request.method !== "GET") return refuseUpgrade(log, "not-get", 400);
      if (url.search) return refuseUpgrade(log, "query-string", 400);
      const authorization = request.headers.get("authorization");
      if (!authorization?.startsWith("Bearer ") || authorization.length <= 7)
        return refuseUpgrade(log, "auth-missing", 401);
      if (!(await reloadDevices().catch(() => undefined)))
        return refuseUpgrade(log, "pairing-unavailable", 503, { "retry-after": "1" });
      const device =
        matchDevice(devices, authorization) ??
        // When he can't be saved right now, 503 lets him keep his secret and try again.
        (await claim(authorization).catch(() => "unsaved" as const));
      if (device === "unsaved")
        return refuseUpgrade(log, "pairing-unavailable", 503, { "retry-after": "1" });
      if (!device) leaving?.refused(authorization);
      if (!device)
        return refuseUpgrade(
          log,
          pairedDeviceId !== undefined && devices.length === 0 ? "pairing-revoked" : "auth-invalid",
          401,
        );
      if (stopping) return refuseUpgrade(log, "shutdown", 503, { "retry-after": "1" });
      if (!sockets.has(device.id) && sockets.size >= streamLimits.maxSessions)
        return refuseUpgrade(log, "busy", 503, { "retry-after": "1" });
      socketCount += 1;
      if (srv.upgrade(request, { data: { device, socket: socketCount, version } }))
        return undefined;
      return refuseUpgrade(log, "upgrade-failed", 426);
    },
    websocket: {
      maxPayloadLength: streamLimits.maxMessageBytes,
      backpressureLimit: v3Limits.socketQueueBytes,
      closeOnBackpressureLimit: true,
      perMessageDeflate: false,
      idleTimeout: 0,
      open: (ws) => (isGuest(ws) ? openGuest(ws) : openSession(ws as PuckSocket)),
      message: (ws, raw) => {
        if (isGuest(ws)) return ws.data.guest?.receive(raw);
        const { device, session } = (ws as PuckSocket).data;
        if (sockets.get(device.id) === ws) session?.receive(raw);
      },
      pong: (ws, words) => {
        if (!isGuest(ws)) return;
        ws.data.heardAt = performance.now();
        if (words.toString() !== stillThere) return;
        ws.data.asker?.();
        ws.data.asker = undefined;
      },
      close: (ws, code, reason) => {
        if (isGuest(ws)) return guestLeft(ws, reason);
        log("v2-socket-closed", { socket: ws.data.socket, code });
        retire(ws as PuckSocket, code, peerCloseReason(code));
      },
      error: (_error, ws) => {
        if (isGuest(ws)) return guestLeft(ws, "socket-error");
        log("v2-socket-error", { socket: ws.data.socket });
        retire(ws as PuckSocket, 1011, "socket-error");
      },
    },
  });
  const pings = setInterval(() => {
    for (const ws of guests)
      if (performance.now() - ws.data.heardAt > guestGoneMs) ws.terminate();
      else ws.ping();
  }, guestPingMs);
  const poll = setInterval(() => {
    conversations.observeProvider();
    void reloadDevices().catch(() => undefined);
  }, pairingPollMs);
  const host = bind.includes(":") ? `[${bind}]` : bind;

  return {
    port: server.port,
    wsUrl: `wss://${host}:${server.port}${v2SessionPath}`,
    conversationUrl: `wss://${host}:${server.port}${v3SessionPath}`,
    reloadDevices,
    // Tells this device its settings again, or all of them. With show, he shows something on his ring for a moment.
    tellSettings: (deviceId?: string, show: Show | false = false) => {
      for (const [id, ws] of sockets)
        if (deviceId === undefined || id === deviceId) ws.data.session?.tellSettings?.(show);
    },
    // Whether this pairing, with exactly this credential, was in the list at the last look.
    isPaired: ({ deviceId, credential }: ConversationOwner) =>
      matches({ id: deviceId, credentialSha256: credential }),
    conversations: {
      size: conversations.size,
      detached: conversations.detached,
      observeProvider: conversations.observeProvider,
    },
    stop: async () => {
      if (stopping) return;
      stopping = true;
      clearInterval(poll);
      clearInterval(pings);
      for (const ws of guests) ws.close(1001, "shutdown");
      for (const ws of sockets.values()) retire(ws, 1001, "shutdown");
      conversations.clear();
      await retirements.all();
      await server.stop(true);
      await refreshing?.catch(() => undefined);
    },
  };
};
