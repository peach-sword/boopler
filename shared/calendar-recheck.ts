import type { ToolHub } from "./tool-hub.ts";

export const calendarRecheckDelaysMs = [2_000, 10_000, 30_000, 120_000, 600_000] as const;

// After an uncertain Calendar change, also one from before a restart, read
// again a few times. These reads never repeat the change. While doubt stays,
// writes stay blocked; the next requested change reads once more by itself.
export const createCalendarRecheck = (
  hub: () => ToolHub | undefined,
  log: (event: string, fields: Record<string, unknown>) => void,
  delaysMs: readonly number[] = calendarRecheckDelaysMs,
) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active = false;
  let stopped = false;
  const run = async (attempt: number) => {
    const result = await Promise.resolve(hub()?.reconcileCalendar()).catch(() => undefined);
    const open = hub()?.calendarOperator();
    log("calendar-recheck", {
      attempt: attempt + 1,
      outcome: result?.ok ? result.result : "read-failed",
      ...(open ? { operator: open } : {}),
    });
    if (open) schedule(attempt + 1);
    else active = false;
  };
  const schedule = (attempt: number) => {
    const delay = delaysMs[attempt];
    if (delay !== undefined && !stopped) timer = setTimeout(() => void run(attempt), delay);
  };
  return {
    start: () => {
      const open = hub()?.calendarOperator() !== undefined;
      const begin = open && !active;
      active = open;
      if (begin) schedule(0);
    },
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
  };
};
