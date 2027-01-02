import { attrs, createElement, createMixin, css, on, type MixInput } from "remix/component";

import { mergeStyles, visuallyHidden, type Styles } from "#remixcn/lib/styles.ts";
import type { PressCount } from "../../../../shared/press.ts";
import type { PuckLight } from "../../../../shared/puck-light.ts";
import { routes } from "../../routes.ts";
import {
  lowBatteryBlink,
  type Boopler,
  type OwnPicture,
  type Room,
  type Spot,
  type View,
} from "../../state.ts";
import { OpenEvent, picturesOf } from "./shared.tsx";
import type { Picture } from "./picture-types.ts";

/** In a narrow window, the Booplers are a row of tiles above the wall. */
export const narrow = "@media (max-width: 56rem)";
/** A phone held upright. Sideways, there's no height to spare for a second row of buttons. */
export const upright = "@media (max-width: 56rem) and (min-height: 30rem)";
/** So narrow that a button doesn't fit beside a text. */
export const slim = "@media (max-width: 36rem)";
/** A finger needs more room than a mouse. */
export const byFinger = "@media (pointer: coarse)";

/** For screen readers only. */
export const unseen = css(visuallyHidden);

/** Large and light, as everything that he says. */
export const large: Styles = { fontWeight: 300, letterSpacing: "-0.04em", lineHeight: 1.05 };

// Parts of the window

const viewRule = css({
  position: "absolute",
  inset: 0,
  opacity: 0,
  visibility: "hidden",
  // The one that's leaving still lies on top for a moment, and shouldn't catch a click for the next one.
  pointerEvents: "none",
  transition: "opacity 200ms ease, visibility 0s 200ms",
  "&[data-now]": {
    opacity: 1,
    visibility: "inherit",
    pointerEvents: "auto",
    transition: "opacity 260ms ease",
  },
});

/** One part of the window, such as a room. All of them are there all the time, and one of them shows. */
export const view = (isOpen: boolean): MixInput<HTMLElement> => [
  viewRule,
  attrs({ "data-now": isOpen ? "" : undefined }),
];

/** A part with texts instead of a wall. */
export const sheet = css({
  padding: "2.4em 2.6em 3em",
  overflow: "hidden auto",
  scrollbarWidth: "thin",
  scrollbarColor: "var(--border) transparent",
  [narrow]: { padding: "1.6em 1.5em 2.5em" },
});

export const heading = css({ fontSize: "2.35em", ...large });

/** Two of them beside each other, if there's room. */
export const columns = css({
  display: "grid",
  gridTemplateColumns: "1fr 1fr",
  alignContent: "start",
  gap: "3em",
  [narrow]: { gridTemplateColumns: "minmax(0, 1fr)", gap: "2em" },
});

/** How far a text is away from the edge of the surface that it lies on, and how round that is. */
export const inset = "1.1em";
export const round = "1.15em";

/** A soft surface for everything about one thing, such as a service, or what somebody has said. */
export const surface: Styles = { borderRadius: round, backgroundColor: "var(--soft-sm)" };

/** For a row that needs something of its own, with `mergeStyles()`. */
export const rowStyles: Styles = {
  position: "relative",
  display: "flex",
  alignItems: "center",
  gap: "0.9em",
  width: "100%",
  minHeight: "3.9em",
  padding: "0.6em 0",
  textAlign: "start",
  [narrow]: { minHeight: "3.5em" },
};

/** One can press the whole row, and not only its name. It says so when somebody points at it, and its text lies above that. */
export const wholeRow: Styles = {
  cursor: "pointer",
  "&::before": {
    content: '""',
    position: "absolute",
    inset: `0 -${inset}`,
    borderRadius: round,
    transition: "background-color 140ms ease",
  },
  "& > b": { position: "relative" },
  "@media (hover: hover)": { "&:hover::before": { backgroundColor: "var(--soft-sm)" } },
  // Remix writes what's in `@media` last, so this has to weigh more.
  "&&:active::before": { backgroundColor: "var(--soft-md)" },
};

/** A list with a soft surface for each of its rows. */
export const rows = {
  list: css({
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: "0.5em",
    marginTop: "1.7em",
  }),
  item: css({
    ...surface,
    padding: `0 ${inset}`,
    transition: "color 300ms ease",
    // It can't be used right now.
    "&[data-off]": { color: "var(--muted-foreground)" },
  }),
  row: css(
    mergeStyles(rowStyles, {
      // The switch lies above what opens the row.
      "& > input": { zIndex: 1 },
      // The arrow at its end turns around while it's open.
      "& > svg": {
        flex: "none",
        width: "1.3em",
        height: "1.3em",
        margin: "0 -0.15em 0 -0.5em",
        color: "var(--muted-foreground)",
        transition: "rotate 200ms ease",
      },
      "& > [aria-expanded='true'] ~ svg": { rotate: "180deg" },
    }),
  ),
  /** The button with its name, which opens it. */
  opener: css(
    mergeStyles(wholeRow, {
      flex: 1,
      minWidth: 0,
      textAlign: "start",
      "&:focus-visible": { outline: "none" },
      "&:focus-visible::before": { outline: "2px solid var(--ring)" },
    }),
  ),
  name: css({
    marginRight: "auto",
    fontSize: "1.2em",
    fontWeight: 400,
    letterSpacing: "-0.02em",
    "& + small": { whiteSpace: "nowrap" },
  }),
  /** Below the name. */
  line: css({
    display: "block",
    color: "var(--muted-foreground)",
    fontSize: "0.8em",
    letterSpacing: "-0.015em",
    textWrap: "balance",
  }),
  /** How large something is. A number and its unit stay together. */
  size: css({
    flex: "none",
    color: "var(--muted-foreground)",
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  }),
};

/** One of several with a title and a line, in `rows.item`. Its radio is a visible one. */
export const option = {
  row: css(
    mergeStyles(rowStyles, wholeRow, {
      alignItems: "flex-start",
      minHeight: 0,
      padding: "0.95em 0",
      "& > input": { marginTop: "0.05em" },
      [narrow]: { minHeight: 0, padding: "0.9em 0" },
    }),
  ),
  name: css({
    marginRight: "auto",
    fontSize: "1.05em",
    fontWeight: 500,
    letterSpacing: "-0.02em",
  }),
  line: css({
    display: "block",
    marginTop: "0.2em",
    color: "var(--muted-foreground)",
    fontSize: "0.95em",
    fontWeight: 400,
    letterSpacing: "-0.015em",
    lineHeight: 1.4,
    textWrap: "pretty",
  }),
};

/** What something is, such as "Not yet". It's small, so nobody takes it for a button. */
export const tag = css({
  color: "var(--muted-foreground)",
  fontSize: "0.88em",
  letterSpacing: "-0.01em",
  whiteSpace: "nowrap",
});

/** For what went wrong. It keeps its line, so nothing jumps when it comes. */
export const warning = css({ minHeight: "1.3em", marginTop: "0.8em" });

/** One field with its button beside it, such as for a key, and a line below both. */
export const keyForm = {
  form: css({
    display: "grid",
    gridTemplateColumns: "1fr auto",
    alignItems: "end",
    gap: "0.6em",
  }),
  label: css({ display: "grid", gap: "0.4em" }),
  line: css({ gridColumn: "1 / -1", color: "var(--muted-foreground)" }),
};

/** Opens another part of the window. A link keeps its address, so people can still open it in a new tab. */
export const opens = (part: View) =>
  on<HTMLElement, "click">("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.dispatchEvent(new OpenEvent(part));
  });

/**
 * One of several, such as a color. The native radio lies over the whole label and can't be seen. So a click, the arrow keys and screen
 * readers work as the browser has them.
 */
export const choice = {
  around: {
    position: "relative",
    cursor: "pointer",
    "&:has(:focus-visible)": { outline: "2px solid var(--ring)" },
  } satisfies Styles,
  /** It lies on a soft surface, and the one that counts on a bright one with a line around it. */
  surface: {
    display: "flex",
    alignItems: "center",
    gap: "0.6em",
    minHeight: "2.3em",
    backgroundColor: "var(--soft-sm)",
    transition: "background-color 140ms ease, box-shadow 140ms ease, color 140ms ease",
    "&:has(:disabled)": { opacity: 0.45, "& > input": { cursor: "default" } },
    "&:has(:checked)": {
      backgroundColor: "var(--plate)",
      color: "var(--foreground)",
      boxShadow: "inset 0 0 0 1.5px var(--foreground)",
    },
    "@media (hover: hover)": {
      "&:hover:not(:has(:checked, :disabled))": { backgroundColor: "var(--soft-md)" },
    },
    [byFinger]: { minHeight: "44px" },
  } satisfies Styles,
  input: css({
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    margin: 0,
    opacity: 0,
    cursor: "pointer",
  }),
};

/** Shows more below it, in the browser's own way, but with our arrow. */
export const unfolds: Styles = {
  "& > summary": {
    display: "flex",
    alignItems: "center",
    gap: "0.25em",
    width: "max-content",
    minHeight: "2.3em",
    color: "var(--foreground)",
    listStyle: "none",
    cursor: "pointer",
    [byFinger]: { minHeight: "44px" },
  },
  "& > summary::-webkit-details-marker": { display: "none" },
  "& > summary > svg": {
    width: "1.25em",
    height: "1.25em",
    color: "var(--muted-foreground)",
    transition: "rotate 200ms ease",
  },
  "&[open] > summary > svg": { rotate: "180deg" },
  "@media (hover: hover)": { "& > summary:hover > svg": { color: "var(--foreground)" } },
};

/** Something new comes from below. */
export const arrives: Styles = {
  "@media (prefers-reduced-motion: no-preference)": {
    transition: "opacity 400ms ease, translate 500ms cubic-bezier(0.2, 0.8, 0.2, 1)",
    "@starting-style": { opacity: 0, translate: "0 0.8em" },
  },
};

/** How much of a download is here. */
export const bar = css({
  display: "block",
  width: "100%",
  height: "0.4em",
  border: 0,
  borderRadius: "1em",
  overflow: "hidden",
  appearance: "none",
  backgroundColor: "var(--soft-md)",
  "&::-webkit-progress-bar": { backgroundColor: "transparent" },
  "&::-webkit-progress-value": { backgroundColor: "var(--primary)" },
  "&::-moz-progress-bar": { backgroundColor: "var(--primary)" },
});

// Pictures

/** For everything in dark mode that isn't a color. For colors there's `light-dark()`. */
const inDark = (styles: Styles): Styles => ({
  "@media (prefers-color-scheme: dark)": { ":where(:root:not([data-theme='light'])) &": styles },
  ":where(:root[data-theme='dark']) &": styles,
});

/** A picture has its two addresses in `--day` and `--night`, and the right one in `--now`. */
export const byMode: Styles = { "--now": "var(--day)", ...inDark({ "--now": "var(--night)" }) };
export const addresses = ({ day, night }: Picture) => ({
  "--day": `url("${day}")`,
  "--night": `url("${night}")`,
});

/** Where the picture behind him and his light on it lie. When he moves, both follow him in `--moving`. */
const lying: Styles = {
  content: '""',
  position: "absolute",
  zIndex: -1,
  top: "var(--up)",
  left: "50%",
  height:
    "max(var(--zoom) * max(100%, 100cqw / var(--ratio)), var(--up) / var(--y), (100% - (var(--up))) / (1 - var(--y)), 50cqw / min(var(--x), 1 - var(--x)) / var(--ratio))",
  aspectRatio: "var(--ratio)",
  translate: "calc(var(--x) * -100%) calc(var(--y) * -100%)",
  transition:
    "top var(--moving, 0s) ease, height var(--moving, 0s) ease, opacity 400ms ease, background-color 400ms ease",
};

/**
 * What's behind him: a picture that covers everything, with its spot `--x`, `--y` right behind him. It's `--zoom` times as large as it has to
 * be for that, or larger if the spot is near an edge. In the evening, `--dim` makes it darker.
 */
const scenery = css(
  mergeStyles({ "--shade": "0" }, byMode, inDark({ "--shade": "var(--dim, 0)" }), {
    containerType: "size",
    isolation: "isolate",
    overflow: "hidden",
    "&::before": {
      ...lying,
      backgroundImage:
        "linear-gradient(rgb(20 12 4 / var(--shade)), rgb(20 12 4 / var(--shade))), var(--now)",
      backgroundSize: "100% 100%",
    },
  }),
);

const lies = ({ x, y, zoom }: Spot, ratio: number) => ({
  "--ratio": ratio,
  "--x": x,
  "--y": y,
  "--zoom": zoom,
});

/** What his ring does on this page: dark while nobody talks to him, peach while he connects or thinks, and green while he listens. */
export const ringOf = (light: PuckLight) =>
  light === "off" ? undefined : light === "listening" ? light : "connecting";

/** The same with what it does about a press. Once he hears somebody, only that counts. */
export function ringNow({ light, pressed }: Pick<Boopler, "light" | "pressed">) {
  if (!pressed || light === "listening" || light === "thinking") return ringOf(light);
  if (pressed === "runs") return "connecting";
  return typeof pressed === "string" && pressed !== "hold" ? pressed : "counting";
}
/** How many thirds of it are on while it counts. */
export const thirdsOf = (pressed: PressCount | string | undefined) =>
  typeof pressed === "number" ? pressed : 3;
/** For his sign, which is too small for single lights. */
export const signOf = (boopler: Pick<Boopler, "light" | "pressed">): PuckLight => {
  let ring = ringNow(boopler);
  if (ring === "done" || ring === "listening") return "listening";
  return ring === undefined ? "off" : "connecting";
};

/**
 * His light on what's behind him, in the color that his ring has. `--his-light` says how much of it falls where, and `--glows` how bright it is.
 * By day, a light in a color takes the other ones away from a white wall. In the evening, it adds its own.
 */
const hisLight = mergeStyles(
  {
    "--color": "var(--light, var(--listening))",
    "--tint": "color-mix(in oklab, var(--color) 62%, white)",
    "--much": "var(--much-by-day, 0.9)",
    "--glows": "0",
    "--blend": "multiply",
  },
  inDark({ "--tint": "var(--color)", "--much": "0.95", "--blend": "plus-lighter" }),
  {
    "&::after": {
      ...lying,
      backgroundColor: "var(--tint)",
      maskImage: "var(--his-light)",
      maskSize: "100% 100%",
      // The types only know the finished names.
      mixBlendMode: "var(--blend)" as "multiply",
      opacity: "calc(var(--glows) * var(--much))",
    },
  },
);

/** It does what his ring does, see `data-light`. */
const shines = css(
  mergeStyles(hisLight, {
    ":where([data-light='listening']) &": { "--glows": "1" },
    ":where([data-light='done']) &": { "--glows": "1" },
    ":where([data-light='connecting'], [data-light='counting'], [data-light='failed']) &": {
      "--glows": "calc(0.85 * var(--thirds, 3) / 3)",
      "--color": "var(--thinking, var(--connecting))",
    },
    ":where([data-light='low-battery']) &": {
      "--glows": "0",
      "--color": "var(--low-battery, #e0301e)",
    },
    "@keyframes room-breath": { "50%": { opacity: "calc(0.66 * var(--much))" } },
    "@keyframes room-low-battery": {
      "0%, 16.7%, 33.3%, 50%, 66.7%, 83.3%, 100%": { opacity: 0 },
      "2.3%, 14.4%, 35.6%, 47.7%, 69%, 81%": { opacity: "calc(0.92 * var(--much))" },
    },
    "@keyframes room-low-battery-calm": {
      "0%, 100%": { opacity: 0 },
      "15%, 65%": { opacity: "calc(0.85 * var(--much))" },
    },
    ":where([data-light='listening']) &::after": {
      animation: "room-breath 1.7s ease-in-out infinite",
    },
    ":where([data-light='low-battery']) &::after": {
      transition: "none",
      animation: `room-low-battery ${lowBatteryBlink.totalMs}ms linear 1 forwards`,
    },
    "@media (prefers-reduced-motion: reduce)": {
      ":where([data-light]) &::after": { animation: "none" },
      ":where([data-light='low-battery']) &::after": {
        animation: `room-low-battery-calm ${lowBatteryBlink.reducedMs}ms ease-out 1 forwards`,
      },
    },
  }),
);

/** Where people pick a room, his light comes on in the one that they point at, and in the one that he's in. */
const beckons = css(
  mergeStyles(hisLight, inDark({ "&::before": { filter: "brightness(1.4)" } }), {
    "&::after": { transitionDuration: "160ms" },
    ":where(:hover, :focus-visible, :has(:checked, :focus-visible)) > &": { "--glows": "0.8" },
  }),
);

type Size = "large" | "small";

const shows = createMixin<HTMLElement, [room: Room, size: Size]>((handle) => (room, size) => {
  let { ratio, spot, ...sizes } = picturesOf(handle).rooms;
  let { hisLight: light, ...picture } = sizes[size][room];
  return createElement(handle.element, {
    style: { ...addresses(picture), ...lies(spot, ratio), "--his-light": `url("${light}")` },
  });
});

/** One of our rooms with him in it. */
export const inRoom = (room: Room, size: Size = "large"): MixInput<HTMLElement> => [
  scenery,
  shows(room, size),
  shines,
];

/** One of our rooms, for picking it. The button or the label right around it is what people point at. */
export const roomToPick = (room: Room): MixInput<HTMLElement> => [
  scenery,
  shows(room, "small"),
  beckons,
];

/** In the evening, a white wall is still brighter than a wooden one, but neither of them dazzles. */
const dimFor = (light: number) => Math.min(0.6, Math.max(0, 1 - (0.3 + 0.12 * light) / light));

/** By day, one hardly sees the light of a small ring on a dark wall. */
const muchByDay = (light: number) => Math.min(0.9, Math.max(0.15, 1.8 * (light - 0.3)));

/** Nobody knows what's around him there, so his light is only a soft pool on the wall. */
const pool =
  "radial-gradient(circle calc(var(--puck) * 2.3) at calc(var(--x) * 100%) calc(var(--y) * 100%), black 18%, rgb(0 0 0 / 0.42) 38%, rgb(0 0 0 / 0.12) 68%, transparent)";

function ownPicture({ light, name, ratio }: OwnPicture, spot: Spot): MixInput<HTMLElement> {
  let address = routes.picture.href({ name });
  return [
    scenery,
    attrs({
      style: {
        ...addresses({ day: address, night: address }),
        ...lies(spot, ratio),
        "--dim": dimFor(light).toFixed(2),
        "--his-light": pool,
        "--much-by-day": muchByDay(light).toFixed(2),
      },
    }),
  ];
}

/** The same for people's own picture as `roomToPick()` for our rooms. */
export const pictureToPick = (picture: OwnPicture): MixInput<HTMLElement> => [
  ownPicture(picture, picture.spot),
  beckons,
];

/** What's behind him: his room, or people's own picture. */
export const behind = (
  { picture, room }: Pick<Boopler, "picture" | "room">,
  { size, spot = picture?.spot }: { size?: Size; spot?: Spot | undefined } = {},
): MixInput<HTMLElement> =>
  picture?.isUsed && spot ? [ownPicture(picture, spot), shines] : inRoom(room, size);

const tileStyles: Styles = {
  position: "relative",
  display: "grid",
  flex: "none",
  placeItems: "center",
  width: "2.7em",
  height: "2.7em",
  borderRadius: "0.72em",
  // Without it, a white room has no edge on a light page.
  outline: "1px solid light-dark(rgb(0 0 0 / 0.07), rgb(255 255 255 / 0.07))",
  outlineOffset: "-1px",
  "--up": "41%",
  // As large as his sign.
  "--puck": "1.2em",
};

/** His room, as small as his sign. */
export const tile = (own: Styles = {}) => css(mergeStyles(tileStyles, own));

// The wall with him on it, in his room and while somebody adds him

/** Nothing but the wall and him. How large he is and how high he hangs counts for everything inside. */
export const roomStyles: Styles = {
  "--puck": "min(13.2em, 25.5vh)",
  "--up": "calc(50% - 3.9em)",
  // In the middle of what's free above the plate, which is 14.2em high here and 1em above the edge.
  [narrow]: {
    "--puck": "min(10.5em, 22.5vh, 100vh - 22em)",
    "--up": "calc(50% - 7.6em)",
  },
};

/** In the evening, it also takes some light away, so a white bathtub behind it doesn't outshine the texts. */
const glass = (more = ""): Styles => ({
  WebkitBackdropFilter: `blur(1.1em) saturate(1.5)${more}`,
  backdropFilter: `blur(1.1em) saturate(1.5)${more}`,
});

/** What lies on the wall, with everything that one can do there. */
export const panelStyles: Styles = {
  position: "absolute",
  inset: "auto 1em 1em",
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: "1.5em",
  minHeight: "5.6em",
  padding: "0.8em 1.35em 0.8em 0.75em",
  borderRadius: "1.35em",
  background: "light-dark(rgb(255 255 255 / 0.66), rgb(38 36 33 / 0.62))",
  ...glass(),
  ...inDark(glass(" brightness(0.5)")),
  boxShadow: "var(--shadow-md)",
  // The quiet texts would be too weak on a picture.
  "--muted-foreground": "var(--secondary-foreground)",
  // A long list must not reach beyond the window. In a low one, nobody could scroll to the top of something that's only centered.
  "&[data-open]": {
    alignItems: "safe center",
    maxHeight: "calc(100% - 2em)",
    overflow: "hidden auto",
  },
  // Nobody knows how dark or bright people's own picture is, and one has to be able to read on it.
  "&[data-own]": { background: "light-dark(rgb(255 255 255 / 0.74), rgb(38 36 33 / 0.7))" },
  [narrow]: {
    "&:not([data-open])": { flexDirection: "column", alignItems: "stretch", gap: "0.4em" },
  },
};

/** The two elements that hang there. */
export const onWall = {
  wall: css({ position: "absolute", inset: 0 }),
  him: css({
    position: "absolute",
    top: "var(--up)",
    left: "50%",
    width: "var(--puck)",
    height: "var(--puck)",
    margin: "calc(var(--puck) / -2)",
    // Whoever moves the picture behind him can also begin on him.
    pointerEvents: "none",
  }),
};

// He himself, as a sign

const unlitRing = "light-dark(#dcd8d0, #34322e)";
const miniUnlitShadow = `var(--cap-edge), 0 0 0 0.11em ${unlitRing}, 0 0 0 0 ${unlitRing}`;
const miniLowLitShadow =
  "var(--cap-edge), 0 0 0 0.14em color-mix(in oklab, var(--low-battery, #e0301e), white 22%), 0 0 0.7em 0.1em var(--low-battery, #e0301e)";

const miniRule = css({
  display: "block",
  flex: "none",
  width: "1em",
  height: "1em",
  borderRadius: "50%",
  background: "var(--cap)",
  boxShadow: "var(--cap-edge), 0 0 0 0.11em var(--color), 0 0 0 0 var(--color)",
  // He throws a shadow as on a real wall. Without it, one can't see a white ring on something white.
  filter: "drop-shadow(-0.05em 0.08em 0.09em light-dark(rgb(40 32 24 / 0.5), rgb(0 0 0 / 0.55)))",
  transition: "box-shadow 200ms ease, scale 300ms cubic-bezier(0.2, 1.5, 0.4, 1)",
  "&[data-lit]": {
    boxShadow:
      "var(--cap-edge), 0 0 0 0.14em color-mix(in oklab, var(--color), white 22%), 0 0 0.75em 0.12em var(--color)",
  },
  "@keyframes mini-low-battery": {
    "0%, 16.7%, 33.3%, 50%, 66.7%, 83.3%, 100%": { boxShadow: miniUnlitShadow },
    "2.3%, 14.4%, 35.6%, 47.7%, 69%, 81%": { boxShadow: miniLowLitShadow },
  },
  "@keyframes mini-low-battery-calm": {
    "0%, 100%": { boxShadow: miniUnlitShadow },
    "15%, 65%": { boxShadow: miniLowLitShadow },
  },
  "&[data-low-blink]": {
    transition: "none",
    animation: `mini-low-battery ${lowBatteryBlink.totalMs}ms linear 1 forwards`,
  },
  "@media (prefers-reduced-motion: reduce)": {
    "&[data-low-blink]": {
      animation: `mini-low-battery-calm ${lowBatteryBlink.reducedMs}ms ease-out 1 forwards`,
    },
  },
});

export interface MiniOptions {
  color: string;
  /** While he connects or thinks. Without it, it's peach. */
  thinkingColor?: string | undefined;
  /** How large he is, compared with the text. */
  size?: string;
  light?: PuckLight;
  isLit?: boolean;
  /** Unlit ring while `light` is `"off"`, as on the real Boopler. */
  isDarkWhenOff?: boolean;
  /** Plays the 3x red low-battery warning blink while off, then ends unlit. */
  isLowBatteryBlink?: boolean;
}

/** His cap, and the ring in the color that the large one has at the same moment. */
export function mini({
  color,
  isDarkWhenOff = false,
  isLit = false,
  isLowBatteryBlink = false,
  light = "off",
  size,
  thinkingColor = "var(--connecting)",
}: MiniOptions): MixInput<HTMLElement> {
  let ringColor =
    light === "off"
      ? isDarkWhenOff && !isLit
        ? unlitRing
        : color
      : light === "listening"
        ? color
        : thinkingColor;
  return [
    miniRule,
    attrs({
      style: { "--color": ringColor, fontSize: size },
      "data-lit": isLit || light !== "off" ? "" : undefined,
      "data-low-blink": isLowBatteryBlink && light === "off" ? "" : undefined,
    }),
  ];
}
