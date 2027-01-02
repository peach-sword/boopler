import { css, on, type Handle } from "remix/component";

import { mergeStyles, visuallyHidden, type Styles } from "#remixcn/lib/styles.ts";
import type { Texts } from "../../locales/en.ts";
import { isLowBattery, lowBatteryBlinkMs, views, type Boopler, type View } from "../../state.ts";
import { BatteryCompact, lowBatteryDot } from "./battery.tsx";
import { PlusIcon, viewIcons } from "./icons.tsx";
import { act } from "./live.ts";
import { behind, mini, narrow, opens, signOf, ringNow, tile, upright } from "./looks.ts";
import { pageOf } from "./shared.tsx";

export const nameOf = ({ name, room }: Pick<Boopler, "name" | "room">, text: Texts) =>
  name || text.rooms[room];

// The Mac's three buttons lie on the window, and people move it by what's around them, see `window/`.
const onMac = ":where([data-window='mac']) &";

const list: Styles = { [narrow]: { display: "flex", gap: "0.1em", margin: 0 } };
const item: Styles = {
  display: "flex",
  alignItems: "center",
  gap: "0.85em",
  width: "100%",
  borderRadius: "1.05em",
  color: "var(--sidebar-foreground)",
  textAlign: "start",
  textDecoration: "none",
  transition: "color 200ms ease",
  "&:hover": { color: "var(--sidebar-accent-foreground)" },
  "&[aria-current]": {
    background: "var(--sidebar-accent)",
    color: "var(--sidebar-accent-foreground)",
    boxShadow: "var(--shadow-sm)",
  },
  "& > svg": { flex: "none" },
  [onMac]: { WebkitAppRegion: "no-drag" },
};
/** In a narrow window only the pictures are left, but screen readers still say the names. */
const name: Styles = {
  flex: "1 1 auto",
  minWidth: 0,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
  [narrow]: visuallyHidden,
};

// On a phone that's held upright, the Booplers stay at the top, and the four other parts are at the bottom, with their names.
const styles = {
  side: css({
    display: "flex",
    flexDirection: "column",
    gap: "1.5em",
    minHeight: 0,
    padding: "0.9em 0.75em",
    overflow: "hidden auto",
    scrollbarWidth: "none",
    [narrow]: {
      position: "relative",
      flexDirection: "row",
      justifyContent: "space-between",
      padding: "0.7em",
      overflow: "auto hidden",
      // Remix writes this rule after the one below, wherever it stands here.
      [onMac]: { paddingTop: "3.4rem" },
    },
    [upright]: { display: "contents" },
    [onMac]: { paddingTop: "3.4rem", WebkitAppRegion: "drag" },
  }),
  booplers: css(
    mergeStyles(list, {
      [upright]: {
        gridRow: 1,
        gap: "0.3em",
        padding: "0.7em 0.7em 0.6em",
        overflow: "auto hidden",
        scrollbarWidth: "none",
        [onMac]: { paddingTop: "3.4rem" },
      },
    }),
  ),
  wall: tile(),
  boopler: css(mergeStyles(item, { padding: "0.42em" })),
  add: tile({ outlineColor: "var(--border)", color: "var(--muted-foreground)" }),
  more: css(
    mergeStyles({ marginTop: "auto" }, list, {
      [upright]: {
        gridRow: 3,
        display: "grid",
        gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
        gap: "0.2em",
        padding: "0.35em 0.6em calc(0.45em + env(safe-area-inset-bottom))",
      },
    }),
  ),
  view: css(
    mergeStyles(item, {
      height: "2.9em",
      padding: "0 0.95em",
      [narrow]: { justifyContent: "center", width: "3.1em", height: "3.54em", padding: 0 },
      [upright]: { flexDirection: "column", gap: "0.15em", width: "100%", height: "3.4em" },
    }),
  ),
  name: css(name),
  viewName: css(
    mergeStyles(name, {
      [upright]: {
        position: "static",
        flex: "none",
        width: "100%",
        height: "auto",
        margin: 0,
        clipPath: "none",
        fontSize: "0.72em",
        letterSpacing: "-0.02em",
        textAlign: "center",
      },
    }),
  ),
  battery: css({
    flex: "none",
    marginLeft: "auto",
    paddingRight: "0.35em",
    [narrow]: visuallyHidden,
  }),
  narrowLow: css({
    display: "none",
    [narrow]: { display: "block" },
  }),
};

/** On the left: every Boopler with a piece of his wall, and below them the other parts of the window. */
export function Side(handle: Handle<{ now: View }>) {
  const current = (view: View) => (handle.props.now === view ? "page" : undefined);
  let seenBlinks = new Map<string, number>();
  let isFirstRender = true;
  let blinking = new Set<string>();
  let blinkTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const clearBlink = (id: string) => {
    clearTimeout(blinkTimers.get(id));
    blinkTimers.delete(id);
    blinking.delete(id);
  };
  handle.signal.addEventListener("abort", () => {
    for (let timer of blinkTimers.values()) clearTimeout(timer);
    blinkTimers.clear();
    blinking.clear();
  });

  return () => {
    let { state, text } = pageOf(handle);
    if (isFirstRender) {
      isFirstRender = false;
      for (let one of state.booplers) seenBlinks.set(one.id, one.lowBatteryBlink ?? 0);
    }
    for (let one of state.booplers) {
      let blinkCount = one.lowBatteryBlink ?? 0;
      let seen = seenBlinks.get(one.id);
      if (seen === undefined || one.light !== "off") {
        seenBlinks.set(one.id, blinkCount);
        clearBlink(one.id);
      } else if (blinkCount > seen) {
        seenBlinks.set(one.id, blinkCount);
        clearBlink(one.id);
        let id = one.id;
        blinking.add(id);
        handle.queueTask(() => {
          clearTimeout(blinkTimers.get(id));
          let isReduced =
            typeof window !== "undefined" &&
            window.matchMedia("(prefers-reduced-motion: reduce)").matches;
          blinkTimers.set(
            id,
            setTimeout(
              () => {
                clearBlink(id);
                void handle.update();
              },
              lowBatteryBlinkMs(isReduced) + 40,
            ),
          );
        });
      }
    }

    return (
      <nav aria-label={text.menu.label} mix={styles.side}>
        <ul mix={styles.booplers}>
          {state.booplers.map((one) => {
            let isLowBlink = blinking.has(one.id) && one.light === "off";
            let isLow = isLowBattery(one.battery);
            return (
              <li key={one.id}>
                <a
                  href={`/${one.id}`}
                  data-light={ringNow(one)}
                  style={{ "--light": one.color, "--thinking": one.thinkingColor }}
                  aria-current={current(one.id)}
                  mix={[styles.boopler, opens(one.id)]}
                >
                  <span mix={[styles.wall, behind(one, { size: "small" })]}>
                    <i
                      mix={mini({
                        color: one.color,
                        thinkingColor: one.thinkingColor,
                        light: signOf(one),
                        size: "1.2em",
                        isDarkWhenOff: true,
                        isLowBatteryBlink: isLowBlink,
                      })}
                    />
                    {isLow && <span aria-hidden="true" mix={[lowBatteryDot, styles.narrowLow]} />}
                  </span>
                  <span mix={styles.name}>{nameOf(one, text)}</span>
                  {one.battery && (
                    <span mix={styles.battery}>
                      <BatteryCompact battery={one.battery} text={text.him} />
                    </span>
                  )}
                </a>
              </li>
            );
          })}
          <li key="add">
            <button
              type="button"
              mix={[styles.boopler, on("click", () => void act({ do: "add" }))]}
            >
              <span mix={styles.add}>
                <PlusIcon />
              </span>
              <span mix={styles.name}>{text.add}</span>
            </button>
          </li>
        </ul>
        <ul mix={styles.more}>
          {views.map((view) => {
            let ViewIcon = viewIcons[view];
            return (
              <li key={view}>
                <a href={`/${view}`} aria-current={current(view)} mix={[styles.view, opens(view)]}>
                  <ViewIcon />
                  <span mix={styles.viewName}>{text.menu[view]}</span>
                </a>
              </li>
            );
          })}
        </ul>
      </nav>
    );
  };
}
