import type { JsonSchema } from "./service.ts";

const isObject = (value: unknown): value is JsonSchema =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The fields of a call that the tool doesn't have. Many services leave them out without a word, and then something
 * else happens than the AI believes. OpenAI's small text model put the number of a list next to the task instead of
 * into it in 5 of 189 calls, and the coffee landed in Todoist's inbox.
 */
export const strangeFields = (schema: unknown, value: unknown, at = ""): readonly string[] => {
  if (!isObject(schema)) return [];
  if (Array.isArray(value)) return value.flatMap((one) => strangeFields(schema.items, one, at));
  const { properties, additionalProperties } = schema;
  // Without a list of its fields, or with several, it may take anything.
  if (!isObject(value) || !isObject(properties) || additionalProperties) return [];
  if (["anyOf", "oneOf", "allOf", "$ref"].some((one) => one in schema)) return [];
  return Object.entries(value).flatMap(([name, its]) =>
    name in properties ? strangeFields(properties[name], its, `${at}${name}.`) : [`${at}${name}`],
  );
};
