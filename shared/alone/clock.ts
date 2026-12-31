// The time comes with OpenAI's answer, but in UTC. So he also gets how far the clock at home is ahead of it, for the
// next ten years: from when on, in seconds since 1970, and by how many seconds. He takes the last one that has begun,
// and doesn't have to know any time zones.
export type ClockChange = readonly [from: number, ahead: number];

const day = 86_400;
// Shorter than the time between any two changes, also in Morocco, where the clock changes for Ramadan.
const step = 14 * day;

export const clockChanges = (
  timeZone: string,
  now: Date,
  years = 10,
): readonly [ClockChange, ...ClockChange[]] => {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  });
  const aheadAt = (seconds: number) => {
    const parts = format.formatToParts(seconds * 1000);
    const of = (type: Intl.DateTimeFormatPartTypes) =>
      Number(parts.find((part) => part.type === type)?.value);
    const there = Date.UTC(
      of("year"),
      of("month") - 1,
      of("day"),
      of("hour"),
      of("minute"),
      of("second"),
    );
    return there / 1000 - seconds;
  };
  const begin = Math.floor(now.getTime() / 1000);
  const changes: [ClockChange, ...ClockChange[]] = [[0, aheadAt(begin)]];
  for (let from = begin; from < begin + years * 365 * day; from += step) {
    let [before, after] = [from, from + step];
    const ahead = aheadAt(after);
    if (ahead === aheadAt(before)) continue;
    while (after - before > 1) {
      const middle = Math.floor((before + after) / 2);
      if (aheadAt(middle) === ahead) after = middle;
      else before = middle;
    }
    changes.push([after, ahead]);
  }
  return changes;
};

export const aheadOf = (changes: readonly ClockChange[], seconds: number) =>
  changes.findLast(([from]) => from <= seconds)?.[1] ?? 0;

// The time at home for the date in OpenAI's answer, in the words that go into the start.
export const timeAtHome = (changes: readonly ClockChange[], date: string) => {
  const seconds = Date.parse(date) / 1000;
  return new Date((seconds + aheadOf(changes, seconds)) * 1000).toLocaleString("en-GB", {
    timeZone: "UTC",
    dateStyle: "full",
    timeStyle: "short",
  });
};
