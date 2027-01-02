import { css, Fragment, type Handle } from "remix/component";

import type { Styles } from "#remixcn/lib/styles.ts";
import { lowBatteryBlink, pressShowMs } from "../../state.ts";
import { arcMask } from "./light-ring.ts";
import { addresses, byMode } from "./looks.ts";
import { picturesOf } from "./shared.tsx";

/*
 * The ring geometry (`light-ring.ts`), puck images (`puck/`), and `.his-light` styling in `app.css`
 * work together; keep these ratios aligned when changing the light ring artwork.
 */

/** The element around `<Light>` is as wide as he is (`--puck`). */
const layer: Styles = {
  position: "absolute",
  // The pictures show more wall than the Boopler: he takes up 38.05% of their width.
  inset: "calc(var(--puck) * -0.814)",
  backgroundSize: "100% 100%",
  pointerEvents: "none",
};
/** Never quite off, so it's drawn already when he is pressed. */
const waiting: Styles = {
  opacity: 0.001,
  transition: "opacity 90ms linear",
  willChange: "opacity, rotate",
};
/*
 * His light on top of the picture of him, in any color. The picture has no color of its own. It says how much the light covers him, and what
 * becomes of the color there: paler at the LEDs, and deeper towards the edges.
 */
const light: Styles = {
  ...layer,
  ...byMode,
  inset: 0,
  backgroundImage: "var(--now)",
  backgroundBlendMode: "hard-light",
  maskImage: "var(--now)",
  maskSize: "100% 100%",
  transition: "background-color 400ms ease",
};
const turn: Styles = { "@keyframes puck-turn": { to: { rotate: "1turn" } } };
const lowBatteryPulse: Styles = {
  "@keyframes puck-low-battery": {
    "0%, 16.7%, 33.3%, 50%, 66.7%, 83.3%, 100%": { opacity: 0.001 },
    "2.3%, 14.4%, 35.6%, 47.7%, 69%, 81%": { opacity: 1 },
  },
  "@keyframes puck-low-battery-calm": {
    "0%, 100%": { opacity: 0.001 },
    "15%, 65%": { opacity: 0.92 },
  },
};
const calm = "@media (prefers-reduced-motion: reduce)";

const styles = {
  body: css({ ...layer, ...byMode, backgroundImage: "var(--now)" }),
  grain: css({
    ...layer,
    backgroundSize: "64px 64px",
    maskImage: "radial-gradient(closest-side, black 90%, transparent)",
    maskSize: "100% 100%",
  }),
  /** While he connects or thinks, a piece of the ring runs around him. */
  arc: css({
    ...layer,
    ...waiting,
    ...turn,
    maskImage: arcMask,
    maskSize: "100% 100%",
    ":where([data-light='connecting']) &": {
      opacity: 1,
      animation: "puck-turn 0.9s linear infinite",
    },
    [calm]: { maskImage: "none", ":where([data-light]) &": { animation: "none" } },
  }),
  // The picture inside turns back, so only the arc moves.
  arcLight: css({
    ...light,
    ...turn,
    backgroundColor: "var(--thinking, var(--connecting))",
    willChange: "rotate",
    ":where([data-light='connecting']) &": {
      animation: "puck-turn 0.9s linear infinite reverse",
    },
    [calm]: { ":where([data-light]) &": { animation: "none" } },
  }),
  /** While he listens, the whole ring breathes. Beside others that he gets compared with, only `--part` of it is lit, and it stands still. */
  breath: css({
    ...layer,
    ...waiting,
    "@keyframes puck-breath": { "50%": { opacity: 0.72 } },
    ":where([data-light='listening']) &": {
      opacity: 1,
      animation: "puck-breath 1.7s ease-in-out infinite",
    },
    ":where([data-light='part'], [data-light='counting']) &": {
      opacity: 1,
      maskImage: "var(--part)",
    },
    [calm]: { ":where([data-light]) &": { animation: "none" } },
    // What came of a press: once and calm, or two blinks. Nothing moves there, so it's the same without motion.
    "@keyframes puck-done": {
      "0%, 100%": { opacity: 0.001 },
      "15%, 55%": { opacity: 1 },
    },
    "@keyframes puck-failed": {
      "0%, 36%, 58%, 100%": { opacity: 0.001 },
      "6%, 30%, 64%, 88%": { opacity: 1 },
    },
    ":where([data-light='done']) &&": {
      animation: `puck-done ${pressShowMs.done}ms linear 1 forwards`,
    },
    ":where([data-light='failed']) &&": {
      animation: `puck-failed ${pressShowMs.failed}ms linear 1 forwards`,
    },
  }),
  breathLight: css({
    ...light,
    backgroundColor: "var(--light, var(--listening))",
    ":where([data-light='counting'], [data-light='failed']) &": {
      transition: "none",
      backgroundColor: "var(--thinking, var(--connecting))",
    },
  }),
  /** Right as a conversation ends at <= 5% battery (not charging), the whole ring blinks red 3 times and goes off. */
  lowBattery: css({
    ...layer,
    ...waiting,
    ...lowBatteryPulse,
    transition: "none",
    ":where([data-light='low-battery']) &": {
      animation: `puck-low-battery ${lowBatteryBlink.totalMs}ms linear 1 forwards`,
    },
    [calm]: {
      ":where([data-light='low-battery']) &": {
        animation: `puck-low-battery-calm ${lowBatteryBlink.reducedMs}ms ease-out 1 forwards`,
      },
    },
  }),
  lowBatteryLight: css({
    ...light,
    transition: "none",
    backgroundColor: "var(--low-battery, #e0301e)",
  }),
};

/**
 * The pictures of the Boopler, with the light in his ring. `data-light` on an element further up says what the ring does,
 * `connecting`, `listening`, `part`, `counting`, `done`, `failed`, or `low-battery`, and `--thinking` and `--light` in which color. Without it, the ring is dark.
 */
export function Light(handle: Handle) {
  return () => {
    let { body, glow, grain } = picturesOf(handle).him;
    return (
      <Fragment>
        <span mix={styles.body} style={addresses(body)} />
        <span mix={styles.arc}>
          <span mix={styles.arcLight} style={addresses(glow)} />
        </span>
        <span mix={styles.breath}>
          <span mix={styles.breathLight} style={addresses(glow)} />
        </span>
        <span mix={styles.lowBattery}>
          <span mix={styles.lowBatteryLight} style={addresses(glow)} />
        </span>
        <span mix={styles.grain} style={{ backgroundImage: `url("${grain}")` }} />
      </Fragment>
    );
  };
}
