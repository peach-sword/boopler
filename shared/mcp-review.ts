import { objectOf, type JsonObject } from "./mcp-client.ts";

// The shared gate's rules for a discovered MCP tool. The hub applies them
// before it registers a reviewed tool; the desktop setup shows the same result
// before the person enables one, so nothing passes review that the gate refuses.

export type FieldProblem = "not_text" | "protected_name" | "unsupported_rule";

export type ToolProblem = "opaque_tool" | "unsupported_schema" | "required_field_unusable";

export type ReviewedProperty = {
  readonly name: string;
  readonly required: boolean;
  readonly description: string;
  readonly values: readonly string[] | null;
  readonly problem: FieldProblem | null;
};

export type SchemaReview = {
  readonly problem: ToolProblem | null;
  readonly fields: readonly ReviewedProperty[];
};

const schemaKeys = new Set([
  "type",
  "properties",
  "required",
  "additionalProperties",
  "title",
  "description",
  "$schema",
]);
const propertyKeys = new Set([
  "type",
  "title",
  "description",
  "default",
  "enum",
  "minLength",
  "maxLength",
]);

export const opaqueTool = (name: string) => /shell|command|exec|sudo|terminal/i.test(name);

export const protectedField = (name: string) =>
  /path|file|command|script|secret|credential|token|password|auth|session|key|env|url|uri|header/i.test(
    name,
  );

const requiredOf = (schema: JsonObject): readonly string[] | undefined => {
  if (schema.required === undefined) return [];
  return Array.isArray(schema.required) && schema.required.every((key) => typeof key === "string")
    ? (schema.required as string[])
    : undefined;
};

export const schemaShapeProblem = (schema: JsonObject | undefined) =>
  schema?.type !== "object" ||
  !objectOf(schema.properties) ||
  requiredOf(schema) === undefined ||
  Object.keys(schema).some((key) => !schemaKeys.has(key));

export const fieldProblem = (name: string, property: unknown): FieldProblem | null => {
  const rule = objectOf(property);
  if (rule?.type !== "string") return "not_text";
  if (protectedField(name)) return "protected_name";
  if (Object.keys(rule).some((key) => !propertyKeys.has(key))) return "unsupported_rule";
  if (rule.enum !== undefined && !(Array.isArray(rule.enum) && rule.enum.every(isString)))
    return "unsupported_rule";
  return null;
};

const isString = (value: unknown): value is string => typeof value === "string";

const plain = (value: unknown) =>
  typeof value === "string"
    ? value
        .replace(/[\p{Cc}\p{Cf}]/gu, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 200)
    : "";

export const reviewSchema = (tool: string, schema: JsonObject | undefined): SchemaReview => {
  if (opaqueTool(tool)) return { problem: "opaque_tool", fields: [] };
  if (!schema || schemaShapeProblem(schema)) return { problem: "unsupported_schema", fields: [] };
  const properties = objectOf(schema.properties)!;
  const required = new Set(requiredOf(schema));
  const fields = Object.entries(properties)
    .map(([name, property]): ReviewedProperty => {
      const rule = objectOf(property);
      const problem = fieldProblem(name, property);
      return {
        name,
        required: required.has(name),
        description: plain(rule?.description ?? rule?.title),
        values: problem === null && Array.isArray(rule?.enum) ? (rule.enum as string[]) : null,
        problem,
      };
    })
    .toSorted((a, b) => Number(b.required) - Number(a.required) || a.name.localeCompare(b.name));
  const unusable = fields.some((field) => field.required && field.problem !== null);
  return { problem: unusable ? "required_field_unusable" : null, fields };
};

// The effect Boopler proposes from the tool's name. The person confirms or
// changes it; a server's own hints, such as readOnlyHint, never decide it.
export const suggestedEffect = (tool: string) => {
  const words = tool.toLowerCase().split(/[_\W]+/);
  const has = (...verbs: string[]) => words.some((word) => verbs.includes(word));
  if (has("send", "reply", "forward", "post", "publish", "share", "invite")) return "send" as const;
  if (has("delete", "remove", "trash", "destroy", "archive", "spam")) return "delete" as const;
  if (has("move")) return "move" as const;
  if (has("copy", "duplicate")) return "copy" as const;
  if (has("rename")) return "rename" as const;
  if (has("open", "launch")) return "open" as const;
  if (has("get", "list", "search", "read", "find", "fetch", "query", "lookup", "show", "download"))
    return "read" as const;
  return "write" as const;
};
