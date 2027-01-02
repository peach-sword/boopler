import { css, Fragment, on, type Handle, type RemixNode } from "remix/component";

import type { Styles } from "#remixcn/lib/styles.ts";
import { MoreIcon } from "./icons.tsx";
import { arrives, bar, byFinger, inset, narrow, round, rows } from "./looks.ts";
import { Wrong } from "./signs.tsx";

/** One thing on the left, which takes all the room, and one on the right. */
const line: Styles = {
  display: "flex",
  justifyContent: "space-between",
  gap: "1em",
  "& > :first-child": { flex: "1 1 0", minWidth: 0 },
  // A long name that's alone in its line still has to break.
  "& > :last-child:not(:first-child)": { flex: "none" },
};

/**
 * A plate always lies in a tray, because on the white sheet, one would hardly see it. The tray is the soft surface of its row. What somebody can
 * take instead comes below the plate.
 */
export const plateTray = css({
  ...arrives,
  width: "100%",
  color: "var(--secondary-foreground)",
  textWrap: "pretty",
});
const above = css({ padding: "0.65em 0 0.8em", "&:empty": { display: "none" } });

/** One quiet line above the plate. If something went wrong, it says that instead. */
export function AbovePlate(
  handle: Handle<{ wrong?: string | false | undefined; children?: RemixNode }>,
) {
  return () => {
    let { children, wrong } = handle.props;
    return (
      <Fragment>
        <p role="alert" mix={above}>
          {wrong && <Wrong>{wrong}</Wrong>}
        </p>
        <p aria-live="polite" mix={above}>
          {!wrong && children}
        </p>
      </Fragment>
    );
  };
}

/** What somebody can take instead, or what's still missing. It's a list below the plate. */
export const belowPlate = css({ padding: `0 ${inset}` });

/** For something with a form of its own, instead of `Plate`. */
export const plate = css({
  // Quiet texts would be too weak on it in dark mode.
  "--muted-foreground": "var(--secondary-foreground)",
  padding: `1em ${inset} 1.1em`,
  borderRadius: round,
  background: "var(--plate)",
});

const styles = {
  head: css({ ...line, alignItems: "baseline" }),
  /** Large and light, as the name of a room. */
  name: css({
    color: "var(--foreground)",
    fontSize: "1.5em",
    fontWeight: 300,
    letterSpacing: "-0.03em",
    lineHeight: 1.15,
    overflowWrap: "anywhere",
  }),
  quiet: css({
    display: "block",
    marginTop: "0.1em",
    color: "var(--muted-foreground)",
    fontSize: "0.95em",
  }),
  bar: css({ marginTop: "1.1em" }),
  /** The button only stands beside its text if that has three lines at most. Otherwise it goes below. */
  foot: css({
    ...line,
    flexWrap: "wrap",
    alignItems: "flex-end",
    gap: "0.9em 1em",
    marginTop: "1em",
    "& > :first-child": { flex: "1 1 auto", minWidth: 0, alignSelf: "center" },
    "& > p:first-child": { flexBasis: "min(var(--room), 100%)" },
    "& > :last-child:not(:first-child)": { flex: "none", marginLeft: "auto" },
    "&:has(> small)": { marginTop: "0.2em" },
  }),

  /** As on the plate, everything has a place of its own. */
  row: css({
    ...arrives,
    display: "grid",
    gridTemplate: '"name size take" auto "says size take" auto / minmax(0, 1fr) auto auto',
    alignItems: "center",
    gap: "0.1em 1em",
    padding: "0.85em 0",
    "& > div": { display: "contents" },
    "& b": { gridArea: "name", color: "var(--foreground)", overflowWrap: "anywhere" },
    "& span": { gridArea: "size" },
    "& p": { gridArea: "says", color: "var(--muted-foreground)", fontSize: "0.96em" },
    "& p + *": { gridArea: "take" },
    [narrow]: {
      gridTemplate: "none",
      "& > div": { ...line, alignItems: "baseline" },
      // Its button goes below the text, so that one doesn't become a column of single words.
      "& > div + div": { flexWrap: "wrap", gap: "0.6em 1em", alignItems: "flex-start" },
      "& > div + div > :first-child": { flex: "1 1 11em" },
      "& p + *": { alignSelf: "flex-end", marginLeft: "auto" },
    },
  }),
  /** Its button stands beside the name, and the text gets the whole width. */
  long: css({
    display: "grid",
    gridTemplate: '"name size take" auto "says says says" auto / minmax(0, 1fr) auto auto',
    columnGap: "0.5em",
    "& > div": { display: "contents" },
    "& p + *": { alignSelf: "center" },
  }),
  /** "0.4 of 1.2 GB" needs a lot of room, so it stands beside the bar and not beside the name. */
  loading: css({
    gridColumn: "1 / -1",
    display: "flex",
    alignItems: "center",
    gap: "1em",
    marginTop: "0.6em",
  }),
  more: css({
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "0.3em",
    width: "100%",
    padding: "0.95em 0",
    color: "var(--foreground)",
    textAlign: "start",
    // The arrow is smaller than its icon, and ends where the buttons do.
    "& > svg": {
      flex: "none",
      width: "1.2em",
      height: "1.2em",
      marginRight: "-0.3em",
      color: "var(--muted-foreground)",
      transition: "rotate 200ms ease",
    },
    "&[aria-expanded='true'] > svg": { rotate: "180deg" },
    "@media (hover: hover)": { "&:hover > svg": { color: "var(--foreground)" } },
    [byFinger]: { minHeight: "48px" },
  }),
};

/** What a text needs for three lines, because a letter is about half as wide as it's high. Two words always fit into one line. */
const roomFor = (text: string) => ({
  "--room": `${Math.max(7.4, text.length * 0.17).toFixed(1)}em`,
});
/** Beside a button, so many letters would make a column of six short lines. */
const longText = 90;

export interface PlateProps {
  name: string;
  /** Such as "14 GB", and "3.2 of 14 GB" while it's loading. */
  size?: string | undefined;
  /** A quiet line below the name, such as who made it. */
  quiet?: string | undefined;
  says?: string | undefined;
  /** While it's loading, how much of it is here, from 0 to 1. */
  loaded?: number | undefined;
  /** Its one button, or what stands there instead. */
  children?: RemixNode;
}

/** What counts lies on a plate: its name and its size, what there is to say about it, and one button. */
export function Plate(handle: Handle<PlateProps>) {
  return () => {
    let { children, loaded, name, quiet, says, size } = handle.props;
    let whose = quiet && <small mix={styles.quiet}>{quiet}</small>;
    return (
      <div mix={plate}>
        <div mix={styles.head}>
          <strong mix={styles.name}>{name}</strong>
          {size && <span mix={rows.size}>{size}</span>}
        </div>
        {says && whose}
        {loaded !== undefined && (
          <progress max={1} value={loaded} aria-label={name} mix={[bar, styles.bar]} />
        )}
        <div mix={styles.foot}>
          {/* If there's nothing else to say, the quiet line stands beside the button. */}
          {says ? <p style={roomFor(says)}>{says}</p> : whose}
          {children}
        </div>
      </div>
    );
  };
}

/** One of the things below the plate. The quiet line of a plate is the beginning of its text here. */
export function TrayRow(handle: Handle<Omit<PlateProps, "quiet">>) {
  return () => {
    let { children, loaded, name, says, size } = handle.props;
    let isLoading = loaded !== undefined;
    let isLong = says !== undefined && says.length > longText;
    return (
      <li mix={isLong ? [styles.row, styles.long] : styles.row}>
        <div>
          <b mix={rows.name}>{name}</b>
          {size && !isLoading && <span mix={rows.size}>{size}</span>}
        </div>
        <div>
          <p>{says}</p>
          {children}
        </div>
        {isLoading && (
          <label mix={styles.loading}>
            <progress max={1} value={loaded} aria-label={name} mix={bar} />
            <span mix={rows.size}>{size}</span>
          </label>
        )}
      </li>
    );
  };
}

/** Shows more of them, or hides them again. */
export function TrayOpener(
  handle: Handle<{ isOpen: boolean; onToggle: () => void; children?: RemixNode }>,
) {
  return () => {
    let { children, isOpen } = handle.props;
    return (
      <li>
        <button
          type="button"
          aria-expanded={isOpen}
          mix={[styles.more, on("click", () => handle.props.onToggle())]}
        >
          {children}
          <MoreIcon />
        </button>
      </li>
    );
  };
}
