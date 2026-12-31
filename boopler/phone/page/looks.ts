import { css } from "remix/component";

import { mergeStyles, type Styles } from "#remixcn/lib/styles.ts";
import { large, panelStyles } from "../../app/actions/public/looks.ts";

/*
 * What's different on a phone: the wall fills the whole screen, what the app says is above him, and what people can do is below. So the phone's own
 * sheet, which comes up from below when he's found, and its keyboard never cover the words.
 */

/** Such as the notch, and the line at the bottom. A browser has none, so `practice/` says how large they would be. */
const safe = (side: "top" | "bottom") =>
  `max(env(safe-area-inset-${side}, 0px), var(--safe-${side}, 0px))`;

/** Such as an iPhone SE. */
const small = "@media (max-height: 44rem)";
/** What's left above an open keyboard. */
const low = "@media (max-height: 36rem)";

/** The wall with him on it. */
export const hanging: Styles = {
  "--puck": "min(10.8em, 23vh)",
  "--up": "43%",
  [small]: { "--puck": "min(10.8em, 22vh)", "--up": "47%" },
  [low]: { "--puck": "min(10.8em, 26vh)", "--up": "52%" },
};

/** In the evening, his light can be brighter than the words above him. */
export const dusk = css({
  position: "absolute",
  inset: "0 0 62%",
  background:
    "linear-gradient(light-dark(transparent, rgb(12 10 8 / 0.62)) 30%, light-dark(transparent, rgb(12 10 8 / 0)))",
  pointerEvents: "none",
});

export const says = {
  block: css({
    position: "absolute",
    inset: `calc(${safe("top")} + 3.9em) 1.4em auto`,
    display: "grid",
    justifyItems: "center",
    gap: "0.45em",
    textAlign: "center",
    [small]: { top: `calc(${safe("top")} + 3.3em)` },
    [low]: { top: `calc(${safe("top")} + 0.6em)`, gap: "0.3em" },
  }),
  title: css({
    fontSize: "2.05em",
    ...large,
    lineHeight: 1.12,
    textWrap: "balance",
    [small]: { fontSize: "1.85em" },
    // Beside the round button in the corner.
    [low]: { maxWidth: "10.5em", fontSize: "1.5em" },
  }),
  line: css({
    maxWidth: "21em",
    color: "var(--secondary-foreground)",
    fontSize: "1.02em",
    textWrap: "balance",
  }),
};

/** What lies on the wall, with everything that one can do there. */
export const plate = css(
  mergeStyles(panelStyles, {
    inset: `auto 0.7em calc(${safe("bottom")} + 0.7em)`,
    display: "block",
    minHeight: 0,
    padding: "0.6em",
    borderRadius: "1.6em",
    "&[hidden]": { display: "none" },
  }),
);

const glass: Styles = {
  background: "light-dark(rgb(255 255 255 / 0.66), rgb(38 36 33 / 0.62))",
  WebkitBackdropFilter: "blur(1.1em) saturate(1.5)",
  backdropFilter: "blur(1.1em) saturate(1.5)",
  boxShadow: "var(--shadow-xs)",
};

/** The only thing that one can do here, so it's a plate of its own, where a thumb is. */
const wideStyles: Styles = {
  position: "absolute",
  inset: `auto 0.9em calc(${safe("bottom")} + 0.9em)`,
  height: "3.4em",
  borderRadius: "2em",
  fontSize: "1.05em",
  fontWeight: 500,
};
export const wide = {
  primary: css({
    ...wideStyles,
    background: "var(--primary)",
    color: "var(--primary-foreground)",
    boxShadow: "var(--shadow-md)",
  }),
  quiet: css({ ...wideStyles, ...glass, boxShadow: "var(--shadow-md)" }),
};

/** Stacks two wide thumb-zone buttons cleanly without overlapping. */
export const actions = css({
  position: "absolute",
  inset: `auto 0.9em calc(${safe("bottom")} + 0.9em)`,
  display: "grid",
  gap: "0.55em",
  "& > button": { position: "static", inset: "auto", width: "100%" },
});

/** What's always at the top. */
export const top = css({
  position: "absolute",
  zIndex: 2,
  inset: `calc(${safe("top")} + 0.35em) 0.9em auto`,
  display: "flex",
  alignItems: "center",
  justifyContent: "flex-end",
  gap: "0.5em",
  pointerEvents: "none",
  "& > *": { pointerEvents: "auto" },
});
export const corner = css({
  display: "grid",
  placeItems: "center",
  width: "2.75em",
  height: "2.75em",
  borderRadius: "50%",
  ...glass,
});
