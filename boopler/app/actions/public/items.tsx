import { css, Fragment, on, ref, type Handle } from "remix/component";

import { input } from "#remixcn/ui/input.tsx";
import { switchControl } from "#remixcn/ui/switch.tsx";
import type { Item } from "../../../../shared/connections/types.ts";
import { limits } from "../../state.ts";
import { act } from "./live.ts";
import { pageOf } from "./shared.tsx";

/** How soon a lamp lights up here after somebody has pressed its switch. */
const everyMs = 1_500;

const styles = {
  list: css({ display: "grid", gap: "0.45em", width: "100%" }),
  head: css({
    display: "flex",
    justifyContent: "space-between",
    gap: "1em",
    width: "100%",
    "& > :last-child": { textAlign: "end" },
  }),
  kind: css({ marginTop: "0.6em", color: "var(--muted-foreground)" }),
  item: css({
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr) auto",
    alignItems: "center",
    gap: "0.75em",
  }),
  light: css({
    width: "10px",
    height: "10px",
    borderRadius: "50%",
    boxShadow: "inset 0 0 0 1px var(--muted-foreground)",
    transition: "background-color 300ms ease, box-shadow 300ms ease",
    "&[data-on]": {
      backgroundColor: "var(--listening)",
      boxShadow: "0 0 0.7em 0.1em color-mix(in oklab, var(--listening), transparent 45%)",
    },
  }),
};

/**
 * Everything in a connection that people can name, such as all their Shellys, and whether he may use it. Whatever is on right now lights up. So
 * whoever presses a switch on the wall sees which one it is, and nobody has to compare numbers.
 */
export function Items(handle: Handle<{ id: string; isOpen: boolean; items: Item[] }>) {
  const words = () => pageOf(handle).text.links;

  /** He only asks them all the time while somebody sees this. */
  function look() {
    let { id, isOpen } = handle.props;
    if (isOpen && !document.hidden) void act({ do: "look-at-items", id });
  }
  const watch = ref((_list: HTMLElement, signal) => {
    look();
    let timer = setInterval(look, everyMs);
    signal.addEventListener("abort", () => clearInterval(timer));
  });

  function row({ hasNoName, id: item, isOn, isUsed, name }: Item) {
    let change = (its: { name?: string; isUsed?: boolean }) =>
      void act({ do: "change-item", id: handle.props.id, item, ...its });
    return (
      <div key={item} mix={styles.item}>
        <i aria-hidden="true" data-on={isOn ? "" : undefined} mix={styles.light} />
        {/* Whoever deletes a name sees what it's called without one. */}
        <input
          type="text"
          autoComplete="off"
          aria-label={words().deviceName}
          defaultValue={hasNoName ? "" : name}
          placeholder={name}
          maxLength={limits.name}
          mix={[input(), on("change", (event) => change({ name: event.currentTarget.value }))]}
        />
        <input
          type="checkbox"
          aria-label={`${name}: ${words().mayUse}`}
          checked={isUsed}
          mix={[switchControl({ size: "sm" }), on("change", () => change({ isUsed: !isUsed }))]}
        />
      </div>
    );
  }

  return () => {
    let groups = Map.groupBy(handle.props.items, ({ kind }) => kind);
    return (
      <fieldset mix={[styles.list, watch]}>
        <legend mix={styles.head}>
          <span>{words().itemNames}</span>
          <span>{words().mayUseThem}</span>
        </legend>
        {[...groups].map(([kind, items]) => (
          <Fragment key={kind}>
            <small mix={styles.kind}>{words().kinds[kind](items.length)}</small>
            {items.map(row)}
          </Fragment>
        ))}
      </fieldset>
    );
  };
}
