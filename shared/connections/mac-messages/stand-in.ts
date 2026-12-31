// A made-up Messages that answers like the Mac's own program (`messages.swift`), for the check. The Mac's permission,
// the contacts and what was sent are in the file that it gets. It never sends anything.

import type { Person } from "./people.ts";

export type State = {
  access: "full" | "not-asked" | "refused";
  // What somebody clicks when the Mac asks, and how long they take.
  readonly click: "full" | "refused";
  readonly clickMs: number;
  readonly region: string;
  readonly people: readonly Person[];
  // With whom there's a chat already.
  chats: string[];
  // Whether the iPhone lets this Mac send SMS, and whether somebody is signed in to iMessage.
  readonly accounts: readonly ("sms" | "imessage")[];
  sent: { readonly to: string; readonly text: string; readonly as: string }[];
};

type Request = {
  readonly do: string;
  readonly to?: string;
  readonly text?: string;
  readonly handles?: readonly string[];
};

const answerTo = async (state: State, { do: what, to = "", text = "", handles = [] }: Request) => {
  if (what === "ask" && state.access === "not-asked") {
    await Bun.sleep(state.clickMs);
    state.access = state.click;
  }
  if (["ask", "access"].includes(what) || state.access !== "full") return { access: state.access };
  if (what === "people") return { people: state.people, region: state.region };
  if (what === "chats") return { chats: handles.filter((one) => state.chats.includes(one)) };
  const way = state.accounts.find((one) => one === "imessage" || !to.includes("@"));
  const as = state.chats.includes(to) ? "chat" : way;
  if (!as) return { sent: "signed-out" };
  state.sent.push({ to, text, as });
  state.chats = [...new Set([...state.chats, to])];
  return { sent: as };
};

if (import.meta.main) {
  const file = Bun.argv[2]!;
  const state = (await Bun.file(file).json()) as State;
  const answer = await answerTo(state, await Bun.stdin.json());
  await Bun.write(file, JSON.stringify(state));
  console.log(JSON.stringify(answer));
}
