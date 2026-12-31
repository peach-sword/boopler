import { endConversationDefinition, type Ability } from "../v3-words.ts";
import type { HomeAssistantRecipe } from "./home-assistant.ts";

// What a Boopler can do without a computer. OpenAI's AI decides when, by calling a tool. Each tool belongs to a
// recipe, and that's all he has to know: he fills in the values and does it, without understanding what it's for.
export type Tool = {
  readonly name: string;
  readonly description: string;
  readonly parameters: Readonly<Record<string, unknown>>;
};

// One request with `https`, on the internet or to something at home that has a certificate. He puts these in:
//   {{name}}               the tool that was called
//   {{arguments}}          its values, as OpenAI sends them (JSON)
//   {{arguments as text}}  the same as one JSON string
//   {{argument light}}     one of the values, made safe for an address
//   {{sign-in}}            what he keeps for this service, only in a header. He renews it first if it has run out
// So nothing secret stands in a recipe. What may stand where is in recipes.ts, and he refuses everything else.
export const methods = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
// What OpenAI gets of the answer: its beginning, or only the last "text" in a long one.
export const answers = ["beginning", "last-text"] as const;

export type RequestRecipe = {
  readonly kind: "request";
  readonly method: (typeof methods)[number];
  readonly address: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly takes: (typeof answers)[number];
};

// A whole task for a service on the internet that speaks MCP, such as Notion. He passes it on to OpenAI's normal
// interface, and OpenAI talks to the service. As a part of the conversation itself, one that doesn't answer stops
// everything else, even the light, and a large result holds up his voice.
//
// He makes this request himself (fill.ts), because his OpenAI key and the sign-in are in it, and whoever writes a
// request decides where they go. The package only has what can change without any harm.
export type PassOnRecipe = {
  readonly kind: "pass-on";
  // The address of its MCP server. The sign-in goes there and nowhere else.
  readonly server: string;
  readonly hasSignIn: boolean;
  readonly model: string;
  readonly effort: string;
  readonly instructions: string;
};

export type Recipe =
  | RequestRecipe
  | PassOnRecipe
  | HomeAssistantRecipe
  // He counts the seconds himself and beeps, also without Wi-Fi.
  | { readonly kind: "timer" }
  // He keeps the line in his flash.
  | { readonly kind: "note" }
  // He goes off once his voice has said goodbye.
  | { readonly kind: "end" };

export type Skill = {
  // The recipe's name. A sign-in or a certificate for it has the same one.
  readonly id: string;
  // What people call it, for a service such as Notion.
  readonly service?: string;
  readonly tools: readonly Tool[];
  // What the AI has to know to use them, such as the names of the lights.
  readonly words?: string;
  readonly recipe: Recipe;
  // For something at home that proves who it is with a certificate of its own. He then trusts only this one.
  readonly certificate?: string;
};

const object = (
  properties: Readonly<Record<string, unknown>>,
  required: readonly string[] = [],
) => ({ type: "object", properties, required, additionalProperties: false });

const timer: Skill = {
  id: "timer",
  tools: [
    {
      name: "set_timer",
      description: "Set a timer. Boopler beeps when it's over",
      parameters: object(
        {
          seconds: { type: "integer", minimum: 1, maximum: 86_400 },
          label: { type: "string", description: "What it's for, if somebody said so" },
        },
        ["seconds"],
      ),
    },
  ],
  recipe: { kind: "timer" },
};

const notes: Skill = {
  id: "notes",
  tools: [
    {
      name: "remember",
      description:
        "Remember something for all later conversations, such as a wish, a habit or a name. Also use it when somebody only says how they want things from now on, or wants something forgotten",
      parameters: object(
        {
          note: {
            type: "string",
            description:
              "One short sentence that makes sense on its own. Empty to forget the one in `instead_of`",
          },
          instead_of: {
            type: "integer",
            description:
              "The number of the saved note that this one replaces. Leave it out for a new one",
          },
        },
        ["note"],
      ),
    },
  ],
  recipe: { kind: "note" },
};

const ending: Skill = {
  id: "end",
  tools: [endConversationDefinition],
  recipe: { kind: "end" },
};

// What every one of them can do, whatever people connect.
export const ownSkills: readonly Skill[] = [timer, notes, ending];

export const helperModel = "gpt-6-luna";

export const internetService = ({
  id,
  name,
  address,
  hasSignIn = true,
}: {
  readonly id: string;
  readonly name: string;
  readonly address: string;
  readonly hasSignIn?: boolean;
}): Skill => ({
  id,
  service: name,
  tools: [
    {
      name: `ask_${id}`,
      description: `Get something done in ${name}, such as looking something up or changing it`,
      parameters: object(
        {
          task: {
            type: "string",
            description:
              "The whole task in one or two sentences, with every name and date it needs",
          },
        },
        ["task"],
      ),
    },
  ],
  recipe: {
    kind: "pass-on",
    server: address,
    hasSignIn,
    model: helperModel,
    effort: "low",
    instructions:
      "Do the task with the tools. Answer with the result in one or two short sentences, without lists or links. Say so if it didn't work.",
  },
});

export const abilities = (skills: readonly Skill[]): readonly Ability[] =>
  skills.flatMap(({ service, tools }) =>
    tools.map(({ name, description }) => ({
      name,
      description,
      ...(service && { server: service }),
    })),
  );
