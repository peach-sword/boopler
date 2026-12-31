import type { Ability, JsonSchema } from "./service.ts";

/**
 * Home Assistant has one tool for on and one for off, and says about the second one: "Use for requests like 'turn off'". OpenAI's small text model
 * goes by that. After "Mach die Leselampe nicht aus", the lamp went off in 15 of 24 tries, because the "nicht" got lost. One more sentence for it
 * didn't help enough: with that, 23 of 40 were right. So it first writes down what the person wants, and with that, all of them were. Shellys and
 * devices with a code have one tool for both, where it says whether it should be on, so they don't need this.
 */
const asItIs = "as it is";
const wanted = {
  type: "string",
  enum: ["on", "off", asItIs],
  description:
    "What the user wants it to be, in their own words. “Don't turn it off” is “as it is”",
};
const isForOnOrOff = ({ name }: Ability) => /(?:^|__)HassTurnO(?:n|ff)$/.test(name);
const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

/** What his AI has to fill in. This field is the first one, so it decides before it names anything. */
export const fieldsOf = (ability: Ability): JsonSchema => {
  const { schema } = ability;
  if (!isForOnOrOff(ability)) return schema;
  return {
    ...schema,
    properties: { wanted, ...(schema.properties as object) },
    required: ["wanted", ...listOf(schema.required).filter((one) => one !== "wanted")],
  };
};

/** The order without that field, because Home Assistant doesn't know it. Undefined if everything should stay as it is. */
export const orderIn = (ability: Ability, args: Readonly<Record<string, unknown>>) => {
  if (!isForOnOrOff(ability)) return args;
  const { wanted: its, ...order } = args;
  return typeof its === "string" && its.trim().toLowerCase() === asItIs ? undefined : order;
};

/** He hasn't looked, so he mustn't say that a lamp stays on that's off already. */
export const staysAsItIs =
  "Nothing has happened, because the user wants it to stay as it is. Tell them in a few words that you leave it that way. You haven't looked, so don't say whether it's on.";
