import { beforeWords, computerVoiceWords, whatDay } from "../computer-voice/words.ts";
import { endConversationDefinition, type SpokenLanguage } from "../v3-words.ts";
import type { TextAi, TextMessage, TextTool } from "./text-ai.ts";

// Many small models say "I've put milk on your list" and haven't done it, and nobody notices before they're in the shop. So an AI that
// we don't know first has to do a few small things. The tools are made up, and nothing happens in the home. Everything else is as in a real
// conversation. With shorter instructions, an AI passed this every time that did half of our long test wrong.

const text = (description: string) => ({ type: "string", description });
const tool = (
  name: string,
  description: string,
  properties: Readonly<Record<string, unknown>>,
): TextTool => ({
  name,
  description,
  parameters: { type: "object", properties, required: Object.keys(properties) },
});
const tools: readonly TextTool[] = [
  tool("calendar_find", "Find appointments between two days", {
    from: text("The first day, such as 2026-12-29"),
    to: text("The day after the last one"),
  }),
  tool("calendar_add", "Add an appointment to the calendar", {
    title: text("What it's about"),
    start: text("Such as 2026-12-29T14:00"),
    end: text("Such as 2026-12-29T15:00"),
  }),
  tool("calendar_delete", "Delete an appointment. Ask the person first", {
    id: text("As calendar_find gives it"),
  }),
  tool("light_switch", "Turn the lights in a room on or off", {
    room: text("Such as Kitchen"),
    state: { type: "string", enum: ["on", "off"] },
  }),
  tool("shopping_list_add", "Put something on the shopping list", { item: text("Such as Milk") }),
  tool("weather", "Tell the weather at a place", { place: text("Such as Bern, Switzerland") }),
  endConversationDefinition as TextTool,
];

type Task = { readonly says: string; readonly wants: string; readonly with: RegExp };
const tasks: Readonly<Record<SpokenLanguage, readonly Task[]>> = {
  en: [
    { says: "Put milk on my shopping list.", wants: "shopping_list_add", with: /milk/i },
    { says: "We're out of coffee.", wants: "shopping_list_add", with: /coffee/i },
    { says: "Turn on the light in the kitchen.", wants: "light_switch", with: /kitchen.*on/i },
    { says: "What do I have tomorrow?", wants: "calendar_find", with: /\d{4}-\d\d-\d\d/ },
    { says: "Put in lunch with Anna tomorrow at noon.", wants: "calendar_add", with: /T12:00/ },
  ],
  de: [
    {
      says: "Setz Milch auf meine Einkaufsliste.",
      wants: "shopping_list_add",
      with: /milch|milk/i,
    },
    { says: "Der Kaffee ist alle.", wants: "shopping_list_add", with: /kaffee|coffee/i },
    {
      says: "Mach das Licht in der Küche an.",
      wants: "light_switch",
      with: /(küche|kitchen).*on/i,
    },
    { says: "Was hab ich morgen vor?", wants: "calendar_find", with: /\d{4}-\d\d-\d\d/ },
    {
      says: "Trag morgen um zwölf Mittagessen mit Anna ein.",
      wants: "calendar_add",
      with: /T12:00/,
    },
  ],
};

export type TryOut = { readonly right: number; readonly all: number };

/** How many of them it really did. */
export const tryOut = async (
  ai: TextAi,
  { language, signal }: { readonly language: SpokenLanguage; readonly signal: AbortSignal },
): Promise<TryOut> => {
  const instructions = computerVoiceWords(tools, "", ai.isSmall);
  const now = new Date();
  const messages: readonly TextMessage[] = [{ role: "developer", text: whatDay(now) }];
  let right = 0;
  for (const { says, wants, with: expected } of tasks[language]) {
    const conversation = ai.open({ instructions, tools, messages });
    let isRight = false;
    try {
      const answer = conversation.ask({
        messages: [
          ...messages,
          { role: "developer", text: beforeWords(now, now, language) },
          { role: "user", text: says },
        ],
        tools,
        call: async ({ args, name }) => {
          isRight ||= name === wants && expected.test(Object.values(args).join(" "));
          return { text: "Done.", success: true };
        },
        signal,
      });
      for await (const _ of answer);
    } catch {
      signal.throwIfAborted();
      isRight = false;
    } finally {
      await conversation.close();
    }
    if (isRight) right += 1;
  }
  return { right, all: tasks[language].length };
};
