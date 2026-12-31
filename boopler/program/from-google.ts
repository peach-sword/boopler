import { join } from "node:path";

import type { Connection, Service } from "../../shared/connections/types.ts";
import type { Stretch } from "../../shared/memory/record.ts";
import { readPrivateJson, writePrivateJson } from "../../shared/private-file.ts";
import { createSavedFile } from "./saved-file.ts";

/*
 * Nothing that came from Google Calendar or Gmail may stay once somebody has disconnected it, here or at Google itself. That's number 2 d of
 * https://workspace.google.com/terms/ai-tools/. What came from there can come up again in any later conversation, so everything since the first
 * use goes. Whatever is older can't have come from there.
 */
const services: ReadonlySet<Service> = new Set(["google-calendar", "gmail"]);

/**
 * What an AI that may train hears instead of anything from there, because Google doesn't allow that for its data. No program can see whether it
 * does. So somebody says on the page that it doesn't, once for each account: "Training" in `GOOGLE.md` in `shared/connections`.
 */
export const notWhileItTrains = (
  { name, service }: Pick<Connection, "name" | "service">,
  ai: string,
) =>
  service && services.has(service)
    ? `Nothing was looked up or changed. Google doesn't allow any AI to train with what's in ${name}. So the user first has to confirm on the Boopler's page, under Connections (in German: Verbindungen), that ${ai} doesn't train with their data. The page also shows how. Say in one sentence what's missing and where.`
    : undefined;

/**
 * How long he keeps what came from there once Google doesn't let him in any more. Google's terms don't leave any time for that, so he forgets
 * it as soon as nobody talks to him. For Gmail, a new password is enough, and before Google's review, every sign-in ends after seven days. With
 * two weeks, people could allow it again without losing anything. That needs a yes from Google in writing, and other words in the privacy text:
 * `GOOGLE.md` in `shared/connections`.
 */
const forgetsAfterMs = 0;

type Place = Pick<Connection, "account" | "connectedAt" | "service">;

/** What came from one account. Somebody else's calendar is another source. */
interface Source extends Place {
  service: Service;
  /** Who has used it, with the beginning of the conversation in which they did so for the first time. */
  since: Record<string, string>;
  /** Since when it doesn't let him in any more, or since when another account is there instead. */
  endedAt?: string | undefined;
  /** When the first conversation after that began, for each of them. Nothing in there can come from this source. */
  until?: Record<string, string> | undefined;
  /** Somebody wants it gone. That's noted until it's done, so it also happens after a crash or a problem with the disk. */
  goes?: boolean;
}

const isText = (value: unknown) => typeof value === "string";
const areTexts = (value: unknown): value is Record<string, string> =>
  typeof value === "object" && value !== null && Object.values(value).every(isText);

function isSource(value: unknown): value is Source {
  let { account, connectedAt, endedAt, goes, service, since, until } = (value ?? {}) as Record<
    string,
    unknown
  >;
  return (
    services.has(service as Service) &&
    [account, connectedAt, endedAt].every((one) => one === undefined || isText(one)) &&
    [undefined, true].includes(goes as undefined) &&
    areTexts(since) &&
    (until === undefined || areTexts(until))
  );
}

/**
 * Without a new sign-in, it's the same account. After one, it has to have the same mark. If either side doesn't know that, it can be
 * anybody's.
 */
const isSame = (source: Source, { account, connectedAt, service }: Place) =>
  source.service === service &&
  ((connectedAt !== undefined && source.connectedAt === connectedAt) ||
    (account !== undefined && source.account === account));

const later = (at: string, ms: number) => new Date(Date.parse(at) + ms).toISOString();

/** Somebody wants it gone, or nobody has allowed it again in time. From then on, a new sign-in doesn't bring it back any more. */
const hasToGo = ({ endedAt, goes }: Source) =>
  goes || (endedAt !== undefined && later(endedAt, forgetsAfterMs) <= new Date().toISOString());

/** What this one heard and said while something from there could be in it. When somebody disconnects it, the page says that all of it goes. */
const stretchOf = ({ goes, since, until }: Source, boopler: string): Stretch[] =>
  since[boopler] ? [{ from: since[boopler], to: goes ? undefined : until?.[boopler] }] : [];

/** It's over, and he hasn't begun a new conversation since. So the running one still knows what came from there. */
const isStillKnown = ({ endedAt, since, until }: Source, boopler: string) =>
  Boolean(endedAt && since[boopler] && !until?.[boopler]);

/**
 * Until 29 December 2026, the first uses were noted next to what was said, without the account or the sign-in. Somebody else can have signed
 * in since then, so none of that comes back.
 */
async function notedBefore(folder: string) {
  let { firstUses } = (await readPrivateJson(join(folder, "said.json"))) ?? {};
  return Object.entries(firstUses ?? {}).map(([service, since]) => ({ service, since }));
}

/** Keeps in mind what came from Google, and when it has to go. */
export async function openFromGoogle(folder: string, onProblem: (error: unknown) => void) {
  let file = join(folder, "from-google.json");
  let read = await readPrivateJson(file);
  let noted = read ? read.sources : await notedBefore(folder);
  let sources = Array.isArray(noted) ? noted.filter(isSource) : [];
  let { done, save } = createSavedFile(file, () => ({ version: 1, sources }), onProblem);
  // The next save of what was said leaves the old notes out. So if this fails, the program doesn't start.
  if (!read && sources.length > 0) await writePrivateJson(file, { version: 1, sources });

  function keep(next: Source[]) {
    if (next.length === sources.length && next.every((one, index) => one === sources[index]))
      return;
    sources = next;
    save();
  }

  return {
    /** He's asking it something right now. What comes back can be in his answer even if it didn't work. */
    uses(place: Place, boopler: string, since: string) {
      let { account, connectedAt, service } = place;
      if (!service || !services.has(service)) return;
      let source = sources.find((one) => !one.endedAt && isSame(one, place)) ?? {
        service,
        account,
        connectedAt,
        since: {},
      };
      if (source.since[boopler]) return;
      let next = { ...source, since: { ...source.since, [boopler]: since } };
      keep([...sources.filter((one) => one !== source), next]);
    },

    /** Looks at what's connected right now. */
    follow(connections: Connection[]) {
      let now = new Date().toISOString();
      keep(
        sources.map((source) => {
          if (hasToGo(source)) return source;
          let one = connections.find((connection) => isSame(source, connection));
          let endedAt = one ? one.signedOutAt : (source.endedAt ?? now);
          // Google doesn't always say it at the sign-in. The next day, it's still the same account.
          let account = source.account ?? one?.account;
          if (endedAt !== source.endedAt) return { ...source, account, endedAt, until: undefined };
          return account === source.account ? source : { ...source, account };
        }),
      );
    },

    /** Who has to forget something as soon as somebody disconnects this service, and since when. */
    since(service?: Service): ReadonlyMap<string, string> {
      let all = new Map<string, string>();
      for (let source of sources.filter((one) => one.service === service && !hasToGo(one)))
        for (let [boopler, from] of Object.entries(source.since))
          if (from < (all.get(boopler) ?? "~")) all.set(boopler, from);
      return all;
    },

    /** When that happens by itself, because it doesn't let him in any more. */
    forgetsAt(connection: Connection) {
      let over = sources.find((one) => one.endedAt && !hasToGo(one) && isSame(one, connection));
      return over?.endedAt && later(over.endedAt, forgetsAfterMs);
    },

    /** He begins a conversation. This is what he must not know in it. */
    hides(boopler: string) {
      let now = new Date().toISOString();
      keep(
        sources.map((one) =>
          isStillKnown(one, boopler) ? { ...one, until: { ...one.until, [boopler]: now } } : one,
        ),
      );
      return sources.flatMap((one) => (one.endedAt ? stretchOf(one, boopler) : []));
    },
    /** Whether his running conversation still knows something that he must not know any more. */
    isOutdated: (boopler: string) => sources.some((one) => isStillKnown(one, boopler)),

    /** Somebody disconnects this service, or wants everything forgotten. If he uses it once more after that, it's something new. */
    end(service?: Service) {
      let now = new Date().toISOString();
      keep(
        sources.map((one) =>
          one.goes || (service && one.service !== service)
            ? one
            : { ...one, endedAt: one.endedAt ?? now, goes: true },
        ),
      );
    },

    /** What has to go right now. */
    due: () =>
      sources.filter(hasToGo).map((source) => {
        let whose = Object.keys(source.since);
        let stretches = whose.flatMap((one) =>
          stretchOf(source, one).map((it) => [one, it] as const),
        );
        return { source, stretches: new Map(stretches) };
      }),
    /** It's gone. */
    drop(source: Source) {
      keep(sources.filter((one) => one !== source));
    },
    dropBoopler(boopler: string) {
      keep(
        sources
          .map((source) => {
            if (!source.since[boopler]) return source;
            let { [boopler]: _, ...since } = source.since;
            return { ...source, since };
          })
          .filter(({ since }) => Object.keys(since).length > 0),
      );
    },
    saved: done,
  };
}
