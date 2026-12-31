// A made-up calendar that answers like the Mac's own program (`calendar.swift`), for the check. The Mac's
// permission and the appointments are in the file that it gets.

export type State = {
  access: "full" | "not-asked" | "refused";
  // What somebody clicks when the Mac asks, and how long they take.
  readonly click: "full" | "refused";
  readonly clickMs: number;
  appointments: Appointment[];
};
type Appointment = {
  id: string;
  at: number;
  title: string;
  start: string;
  end: string;
  calendar: string;
  guests?: string[];
  repeats?: true;
};

type Request = Omit<Partial<Appointment>, "repeats"> & {
  readonly do: string;
  readonly repeats?: string;
  readonly words?: string;
  readonly from?: string;
  readonly to?: string;
  readonly isAllowed?: boolean;
};

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const later = (time: string, minutes: number) =>
  new Date(Date.parse(`${time}Z`) + minutes * 60_000).toISOString().slice(0, 16);
const minutesBetween = (start: string, end: string) =>
  (Date.parse(`${end}Z`) - Date.parse(`${start}Z`)) / 60_000;

const answerTo = async (state: State, request: Request) => {
  if (request.do === "ask" && state.access === "not-asked") {
    await Bun.sleep(state.clickMs);
    state.access = state.click;
  }
  if (["ask", "access"].includes(request.do) || state.access !== "full")
    return { access: state.access };
  const { do: what, words = "", from = "", to = "9999", repeats, isAllowed, ...given } = request;
  for (const date of [request.from, request.to, given.start, given.end])
    if (date !== undefined && !/^\d{4}-\d\d-\d\d(T\d\d:\d\d)?$/.test(date))
      return { problem: `${date} is no date such as 2026-12-29.` };
  if (what === "calendars") return { calendars: [{ name: "Home", canChange: true }] };
  if (what === "find") {
    const appointments = state.appointments.filter(
      ({ title, start, end }) =>
        plain(words)
          .split(" ")
          .every((word) => plain(title).includes(word)) &&
        end >= from &&
        start.slice(0, to.length) <= to,
    );
    return { appointments: appointments.toSorted((a, b) => (a.start < b.start ? -1 : 1)) };
  }
  const { start } = given;
  const isTimed = start?.includes("T");
  const times = start === undefined ? {} : { start, at: Date.parse(start) / 1_000 };
  if (what === "add") {
    if (start === undefined) return { problem: "A title and a start are needed." };
    const end = isTimed ? later(start, 60) : start;
    const added = {
      title: "",
      calendar: "Home",
      end,
      ...given,
      ...times,
      ...(repeats ? { repeats: true } : {}),
      id: crypto.randomUUID(),
    };
    state.appointments.push(added as Appointment);
    return { appointment: added };
  }
  const meant = state.appointments.find((one) => one.id === given.id && one.at === given.at);
  if (!meant) return { problem: "This appointment isn't there any more. Look it up again." };
  if (what === "change" && meant.guests && !isAllowed)
    return { wantsYes: `These people are in it, too: ${meant.guests.join(", ")}.` };
  const { at: _at, ...changes } = given;
  if (what === "delete") state.appointments = state.appointments.filter((one) => one !== meant);
  else {
    // Moved to another time, it stays as long as it was.
    const length = meant.start.includes("T") ? minutesBetween(meant.start, meant.end) : 60;
    const end = start === undefined ? meant.end : isTimed ? later(start, length) : start;
    Object.assign(meant, { end }, changes, times);
  }
  return { appointment: meant };
};

if (import.meta.main) {
  const file = Bun.argv[2]!;
  const state = (await Bun.file(file).json()) as State;
  const answer = await answerTo(state, await Bun.stdin.json());
  await Bun.write(file, JSON.stringify(state));
  console.log(JSON.stringify(answer));
}
