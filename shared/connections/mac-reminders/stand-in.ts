// Made-up lists that answer like the Mac's own program (`reminders.swift`), for the check. The Mac's permission and
// the lists are in the file that it gets.

export type State = {
  access: "full" | "not-asked" | "refused";
  // What somebody clicks when the Mac asks, and how long they take.
  readonly click: "full" | "refused";
  readonly clickMs: number;
  readonly lists: { readonly name: string; readonly account?: string }[];
  // The first list is the usual one. If somebody only has lists that they share, there's none.
  readonly hasUsual?: boolean;
  // With the id of the list that it's on, such as "list-0".
  reminders: { id: string; title: string; list: string; when?: string; notes?: string }[];
};

type Request = {
  readonly do: string;
  readonly list?: string;
  readonly newList?: string;
  readonly titles?: readonly string[];
  readonly when?: string;
  readonly notes?: string;
  readonly id?: string;
};

const answerTo = async (
  state: State,
  { do: what, list, newList, titles = [], when, notes, id }: Request,
) => {
  if (what === "ask" && state.access === "not-asked") {
    await Bun.sleep(state.clickMs);
    state.access = state.click;
  }
  if (["ask", "access"].includes(what) || state.access !== "full") return { access: state.access };
  const { hasUsual = true } = state;
  const lists = state.lists.map(({ name, account = "iCloud" }, at) => ({
    id: `list-${at}`,
    name,
    account,
  }));
  const shown = (one: State["reminders"][number]) => ({
    ...one,
    list: lists.find((its) => its.id === one.list)?.name,
  });
  if (what === "lists") return { lists };
  if (what === "complete") {
    const [done] = state.reminders.filter((one) => one.id === id);
    if (!done) return { problem: "This one isn't there any more. Look at the list again." };
    state.reminders = state.reminders.filter((one) => one !== done);
    return { reminders: [shown(done)] };
  }
  if (list && !lists.some((one) => one.id === list))
    return { problem: "This list isn't there any more." };
  if (what === "find")
    return {
      ...(list ? {} : { lists }),
      reminders: state.reminders.filter((one) => !list || one.list === list).map(shown),
    };
  if (when !== undefined && !/^\d{4}-\d\d-\d\d(T\d\d:\d\d)?$/.test(when))
    return {
      problem: `${when} is no date such as 2026-12-29, and no time such as 2026-12-29T14:00.`,
    };
  if (!list && !newList && !hasUsual) return { needsList: true };
  if (newList) {
    lists.push({ id: `list-${lists.length}`, name: newList, account: "iCloud" });
    state.lists.push({ name: newList });
  }
  const added = titles.map((title) => ({
    id: crypto.randomUUID(),
    title,
    list: newList ? lists.at(-1)!.id : (list ?? lists[0]!.id),
    ...(when ? { when } : {}),
    ...(notes ? { notes } : {}),
  }));
  state.reminders.push(...added);
  return { reminders: added.map(shown) };
};

if (import.meta.main) {
  const file = Bun.argv[2]!;
  const state = (await Bun.file(file).json()) as State;
  const answer = await answerTo(state, await Bun.stdin.json());
  await Bun.write(file, JSON.stringify(state));
  console.log(JSON.stringify(answer));
}
