import type { Node } from "./program.ts";

/** What somebody wants from one or more devices. */
export type Wish = {
  readonly isOn?: boolean;
  readonly brightness?: number;
  readonly color?: string;
  readonly warmth?: number;
  readonly open?: number;
  readonly temperature?: number;
  readonly mode?: "heat" | "cool" | "auto";
  readonly do?:
    | "start"
    | "pause"
    | "resume"
    | "stop"
    | "dock"
    | "press"
    | "lock"
    | "unlock"
    | "louder"
    | "quieter"
    | "mute"
    | "unmute";
  readonly program?: string;
  readonly rooms?: readonly string[];
  readonly volume?: number;
  readonly show?: string;
};
/** What a device can do for each of these words. */
export type ByWord<T> = Partial<Record<NonNullable<Wish["do"]>, T>>;
/** One request to the server for a part of a device. */
export type Step = (part: number) => { readonly what: string; readonly args: object };
/** What to do for a wish, or why that isn't possible. With a note, only a part of it is. */
export type Plan =
  | { readonly steps: readonly Step[]; readonly note?: string }
  | { readonly why: string };

export const command =
  (cluster_id: number, command_name: string, payload = {}, extra: object = {}): Step =>
  (endpoint_id) => ({
    what: "device_command",
    args: { endpoint_id, cluster_id, command_name, payload, ...extra },
  });
export const write =
  (path: string, value: number): Step =>
  (part) => ({ what: "write_attribute", args: { attribute_path: `${part}/${path}`, value } });

/** What one part of a device knows and takes. Many can do less than their kind sounds like. */
export const partOf = ({ attributes }: Node, part: number) => {
  const at = (path: string) => attributes[`${part}/${path}`];
  return {
    at,
    number: (path: string) => (typeof at(path) === "number" ? (at(path) as number) : undefined),
    has: (cluster: number, feature: number) =>
      (((at(`${cluster}/65532`) as number | undefined) ?? 0) & feature) !== 0,
    takes: (cluster: number, its: number) =>
      ((at(`${cluster}/65529`) ?? []) as readonly number[]).includes(its),
  };
};
export type Part = ReturnType<typeof partOf>;
