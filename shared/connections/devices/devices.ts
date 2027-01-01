import type { ReadHowCareful } from "../how-careful.ts";
import type { Ability, OpenService } from "../service.ts";
import { SignInError } from "../sign-in.ts";
import type { ConnectingFailure, DeviceKind, Item } from "../types.ts";
import { readCode } from "./code.ts";
import type { FoundTv } from "./lg/find.ts";
import { TvError } from "./lg/talk.ts";
import { openTvs, type TvsOptions } from "./lg/tvs.ts";
import {
  NoAnswer,
  openServer,
  ServerError,
  type DevicesOptions,
  type Node,
  type NodeId,
  type Speaks,
} from "./program.ts";
import {
  openShellys,
  shellyHome,
  type FoundShellys,
  type ShellysOptions,
} from "./shelly/shellys.ts";
import { abilitiesOf, deviceSkills } from "./skills.ts";
import { mayMoveIn, ownName, slidesIn, thingsIn } from "./things.ts";

export { tidy as cleanName } from "./things.ts";
export type { FoundTv } from "./lg/find.ts";
export type { TvsOptions } from "./lg/tvs.ts";
export type { DevicesOptions, NodeId } from "./program.ts";
export { shellyHome } from "./shelly/shellys.ts";
export type { ShellysOptions } from "./shelly/shellys.ts";
export type { Row } from "./skills.ts";

// Everything after that is between him and the device. A slow one takes its time.
const addMs = 120_000;
const comesBackMs = 10_000;
const removeMs = 180_000;

/** Adding a device didn't work, for a reason that the page has words for. */
export class AddingError extends Error {
  constructor(readonly why: ConnectingFailure) {
    super(`a device wasn't added: ${why}`);
  }
}

const whyOf = (error: unknown): ConnectingFailure => {
  if (error instanceof TvError) return "failed";
  if (error instanceof NoAnswer) return "too-late";
  if (!(error instanceof ServerError)) return "failed";
  if (error.reason === "invalid-payload" || error.reason === "passcode-mismatch")
    return "wrong-code";
  if (error.reason === "attestation-rejected") return "unknown-maker";
  if (error.reason === "not-discovered" || error.reason === "timeout") return "no-device";
  return "failed";
};

const addressOf = (node: number) => `device:${node}`;
/** Which one an address means, or `undefined` for every other service. */
export const nodeAt = (address: string): NodeId | undefined => {
  if (address.startsWith("device:")) return Number(address.slice("device:".length));
  return address.startsWith("lg:") || address === shellyHome ? address : undefined;
};
const isShelly = (node: NodeId): node is string =>
  typeof node === "string" && node.startsWith(shellyHome);
/** The own numbers of a device in the network. A Shelly with a code has the same one in both worlds. */
export const numbersOf = ({ attributes }: Node) =>
  ((attributes["0/51/0"] ?? []) as readonly Readonly<Record<string, unknown>>[]).map(
    ({ 4: number }) => Buffer.from(String(number), "base64").toString("hex").toUpperCase(),
  );

/**
 * The devices that people have added, with a code or a yes on the screen, and all their Shellys. Each one is a connection, only the Shellys are one
 * together. The AI uses all of them at once.
 */
export const openDevices = async ({
  folder,
  howCareful = () => "careful",
  howCarefulNow = howCareful,
  onNews,
  log,
  searchSeconds = 30,
  shellys: shellysOptions,
  tvs: tvsOptions,
  ...options
}: DevicesOptions & {
  readonly folder: string;
  readonly howCareful?: ReadHowCareful;
  /** The same for one order. A press can't say anything, so he's more careful then. */
  readonly howCarefulNow?: ReadHowCareful;
  readonly shellys?: ShellysOptions | undefined;
  readonly tvs?: TvsOptions | undefined;
  readonly onNews: () => void;
  readonly log: (event: string, fields: Readonly<Record<string, unknown>>) => void;
}) => {
  const server = openServer({ ...options, folder, onNews, log });
  const tvs = await openTvs({ ...tvsOptions, folder, onNews, log });
  const shellys = await openShellys({
    ...shellysOptions,
    folder,
    hasCode: (id) => server.nodes().some((node) => numbersOf(node).includes(id)),
    howCareful,
    onNews,
    log,
  });
  const translatorFor = (id: string) => (isShelly(id) ? shellys : tvs);
  const all: Speaks = {
    doorsOff: () =>
      shellys.items().flatMap((one) => (one.kind === "opener" && !one.isUsed ? one.name : [])),
    isAllowed: (node) => (isShelly(node) ? shellys.isAllowed(node) : false),
    node: (id) => (typeof id === "number" ? server.node(id) : translatorFor(id).node(id)),
    ask: (what, args, asking) =>
      "node_id" in args && typeof args.node_id === "string"
        ? translatorFor(args.node_id).ask(what, args, asking)
        : server.ask(what, args, asking),
  };
  const skills = deviceSkills(all, howCarefulNow);
  /** What the AI gets for a connection. Each Shelly is a device of its own there, with its own name. */
  const devicesIn = (node: NodeId, name: string): readonly { node: NodeId; name: string }[] =>
    isShelly(node)
      ? shellys
          .items()
          .filter(({ isUsed }) => isUsed)
          .map((its) => ({ node: its.id, name: its.name }))
      : [{ node, name }];
  /** Somebody has taken him off a TV's own list. A device with a code can't do that without going away. */
  const hasForgotten = (node: NodeId) => typeof node === "string" && tvs.hasForgotten(node);
  /** The server knows about a device that's gone after a minute and a half at the latest. A TV that's off isn't gone. */
  const isThere = (node: NodeId) =>
    isShelly(node) ? shellys.isThere() : all.node(node)?.available === true && !hasForgotten(node);
  const withCode = (node: NodeId | undefined) =>
    typeof node === "number" ? server.node(node) : undefined;
  /** What the page shows about one. Nothing before the server has started. */
  const about = (
    node: NodeId,
  ): { readonly kinds: DeviceKind[]; readonly can: readonly Ability[] } | undefined => {
    const each = devicesIn(node, "").map((one) => all.node(one.node));
    if (each.includes(undefined)) return undefined;
    const known = each
      .filter((one) => one !== undefined)
      .map((its) => {
        const things = thingsIn(its, "");
        return {
          kinds: things.map(({ kind }) => kind),
          can: abilitiesOf(things, its, howCareful()),
        };
      });
    const can = new Map(known.flatMap((its) => its.can.map((one) => [one.name, one] as const)));
    return { kinds: known.flatMap(({ kinds }) => kinds), can: [...can.values()] };
  };
  const remove = async (node: NodeId) => {
    if (isShelly(node)) return shellys.forget();
    if (typeof node === "string") return tvs.remove(node);
    // Right after a start, it may only need a moment. If it isn't there at all, the server searches for minutes.
    const end = Date.now() + comesBackMs;
    while (!isThere(node) && Date.now() < end) await Bun.sleep(100);
    await server
      .ask("remove_node", { node_id: node }, { ms: removeMs })
      .catch(() => log("device-not-removed", {}));
  };

  return {
    skills,
    begin: server.begin,
    end: server.end,
    isThere,
    hasForgotten,
    /** The devices that let him in, also those that somebody has taken off the list meanwhile. */
    all: () => server.nodes().map(({ node_id: node }) => node),
    /** LG's TVs that are on right now, in this home. If only one counts, that's quicker. */
    findTvs: tvs.find,
    /** Asks the people in front of a TV whether he may use it. `onQuestion` says that it's on the screen now. */
    addTv: async (tv: FoundTv, onQuestion: () => void, signal: AbortSignal) => {
      let hasAsked = false;
      try {
        await tvs.add(
          tv,
          () => {
            hasAsked = true;
            onQuestion();
          },
          signal,
        );
        return { address: tv.id, node: tv.id, name: tv.name };
      } catch (error) {
        signal.throwIfAborted();
        // Somebody said no, or nobody said anything until the TV took its question away.
        if (hasAsked && error instanceof TvError) throw new AddingError("refused");
        // It was there a moment ago.
        throw new AddingError(error instanceof NoAnswer && !hasAsked ? "no-tv" : whyOf(error));
      }
    },
    /** All Shellys at home. Nothing is in the list before `keepShellys`. */
    findShellys: shellys.find,
    keepShellys: (found: FoundShellys) => shellys.keep(found),
    /** Everything in a connection that people can name, and how many he can't use. Only the Shellys have that. */
    itemsIn: (node: NodeId): { readonly items?: Item[]; readonly locked?: number } =>
      isShelly(node) ? { items: [...shellys.items()], locked: shellys.locked() } : {},
    setItem: shellys.set,
    lookAtItems: shellys.look,
    devicesIn,
    /** With a code: what moves like blinds in there, and whether somebody has allowed all of it. */
    slidesIn: (node: NodeId | undefined, name: string) => {
      const its = withCode(node);
      return its ? slidesIn(its, name) : [];
    },
    mayMoveIn: (node: NodeId | undefined, name: string, moves?: readonly string[]) => {
      const its = withCode(node);
      return its && mayMoveIn(its, name, moves, howCareful());
    },
    close: async () => {
      await Promise.all([server.end(), tvs.close(), shellys.close()]);
    },
    about,
    /** The text of the code in a picture from the camera. */
    read: readCode,
    /** Adds the device with this code, as numbers or as the text of its QR code. */
    add: async (code: string, signal: AbortSignal) => {
      try {
        const node = (await server.ask(
          "commission_with_code",
          { code: code.trim(), network_only: true, discovery_timeout_s: searchSeconds },
          { ms: addMs },
        )) as Node & { readonly node_id: number };
        if (signal.aborted) void remove(node.node_id);
        signal.throwIfAborted();
        return { address: addressOf(node.node_id), node: node.node_id, name: ownName(node) };
      } catch (error) {
        signal.throwIfAborted();
        throw new AddingError(whyOf(error));
      }
    },
    /** Lets a device go, so somebody else can have it. If it isn't there right now, he tries again after the next start. */
    remove,
    /** A device in the list of connections. What he does with it goes through `skills`. */
    lineTo: (node: NodeId): OpenService => ({
      name: async () => undefined,
      abilities: async () => {
        if (isShelly(node)) await shellys.look();
        const its = about(node);
        if (hasForgotten(node)) throw new SignInError("signed-out", "the TV has forgotten him");
        if (!its || !isThere(node)) throw new Error("the device can't be reached");
        return its.can;
      },
      call: async () => ({ content: [], isError: true }),
      keys: () => undefined,
      use: () => undefined,
      isThere: () => isThere(node),
      close: async () => undefined,
      fixed: [],
    }),
  };
};
export type Devices = Awaited<ReturnType<typeof openDevices>>;
