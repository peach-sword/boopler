import { css, on, ref, type Handle } from "remix/component";

import type { Quarters } from "../../../../shared/adding/steps.ts";
import type { Texts } from "../../locales/en.ts";
import { rooms, type Room } from "../../state.ts";
import { partMask } from "./light-ring.ts";
import { Light } from "./light.tsx";
import { narrow, roomToPick, tile } from "./looks.ts";

/*
 * What people press, look at and pick while they add one. The phone's app shows the same, see `phone/`.
 */

const styles = {
  /** Four of him where he hangs otherwise. The real one looks like one of them. */
  parts: css({
    "--puck": "min(8.4em, 17vh)",
    "--at": "var(--up)",
    /** Half of what they need, with some air. The quarters begin at the top, so nothing of it may be cut off. */
    "--half": "calc(var(--puck) * 0.62)",
    "@keyframes parts": { from: { scale: 0.94, opacity: 0 } },
    position: "absolute",
    top: "max(var(--at), var(--half))",
    left: "50%",
    display: "grid",
    gridTemplateColumns: "repeat(4, var(--puck))",
    gap: "calc(var(--puck) * 0.45)",
    translate: "-50% -50%",
    outline: "none",
    animation: "parts 260ms ease",
    [narrow]: {
      "--puck": "min(7.6em, 15vh)",
      // The second row would hang into the furniture.
      "--at": "calc(var(--up) - 1.3em)",
      "--half": "calc(var(--puck) * 1.35)",
      gridTemplateColumns: "repeat(2, var(--puck))",
    },
    // In a low window, there's only room for one row above the question.
    "@media (max-width: 56rem) and (max-height: 40rem)": {
      "--puck": "min(5em, 15vw)",
      "--half": "calc(var(--puck) * 0.62)",
      gridTemplateColumns: "repeat(4, var(--puck))",
    },
  }),
  part: css({
    position: "relative",
    display: "block",
    width: "var(--puck)",
    height: "var(--puck)",
    borderRadius: "50%",
    transition: "scale 200ms ease",
    "@media (hover: hover)": { "&:hover": { scale: 1.06 } },
    // The usual ring is round and green, so it would look like a part of his light.
    "&:focus-visible": { outline: "none" },
    "&:focus-visible::after": {
      content: '""',
      position: "absolute",
      inset: "-0.75em",
      border: "2px solid var(--foreground)",
      borderRadius: "1.4em",
    },
  }),

  rooms: css({
    gridColumn: "1 / -1",
    display: "grid",
    gridTemplateColumns: "repeat(8, minmax(0, 1fr))",
    gap: "0.4em",
    margin: "0.55em 0.35em 0",
    [narrow]: { gridTemplateColumns: "repeat(4, minmax(0, 1fr))" },
  }),
  room: css({
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: "0.5em",
    width: "100%",
    padding: "0.4em 0.4em 0.55em",
    borderRadius: "1.1em",
    color: "var(--secondary-foreground)",
    textAlign: "center",
    transition: "background-color 160ms ease, color 160ms ease",
    "&:hover": { background: "var(--accent)", color: "var(--accent-foreground)" },
  }),
  tile: tile({
    width: "100%",
    height: "auto",
    aspectRatio: 1,
    borderRadius: "0.85em",
  }),
  /** A long name may be wider than its wall. */
  roomName: css({
    justifySelf: "center",
    whiteSpace: "nowrap",
    [narrow]: { fontSize: "0.82em" },
  }),
};

/** "Press me": a fingertip comes down on his button, again and again. */
export const fingertip = css({
  "@keyframes fingertip": {
    "0%, 12%": { scale: 1.7, opacity: 0 },
    "38%": { scale: 1, opacity: 1 },
    "50%": { scale: 0.86, opacity: 1 },
    "80%, 100%": { scale: 1.15, opacity: 0 },
  },
  "&::after": {
    content: '""',
    position: "absolute",
    inset: "36%",
    borderRadius: "50%",
    background: "light-dark(rgb(0 0 0 / 0.1), rgb(255 255 255 / 0.16))",
  },
  "@media (prefers-reduced-motion: no-preference)": {
    "&::after": { animation: "fingertip 2.4s cubic-bezier(0.3, 0, 0.3, 1) infinite" },
  },
});

interface PartsProps {
  words: Texts["adding"];
  onPick(quarters: Quarters): void;
}

/** Which one looks like him? They say nothing about which one is right. */
export function Parts(handle: Handle<PartsProps>) {
  return () => {
    let { onPick, words } = handle.props;
    return (
      <ul
        tabIndex={-1}
        aria-label={words.looksLike}
        // The next Tab goes to the first picture. None of them is chosen before.
        mix={[styles.parts, ref((node: HTMLUListElement) => node.focus())]}
      >
        {([1, 2, 3, 4] as const).map((quarters) => (
          <li key={quarters}>
            <button
              type="button"
              aria-label={words.parts[quarters - 1]}
              data-light="part"
              style={{ "--part": partMask(quarters) }}
              mix={[styles.part, on("click", () => onPick(quarters))]}
            >
              <Light />
            </button>
          </li>
        ))}
      </ul>
    );
  };
}

interface RoomTilesProps {
  names: Texts["rooms"];
  onPick(room: Room, tile: HTMLElement): void;
}

/** Where does he live? One click, and he hangs there. */
export function RoomTiles(handle: Handle<RoomTilesProps>) {
  return () => {
    let { names, onPick } = handle.props;
    return (
      <ul mix={styles.rooms}>
        {rooms.map((room, n) => (
          <li key={room}>
            <button
              type="button"
              mix={[
                styles.room,
                ...(n === 0 ? [ref((node: HTMLButtonElement) => node.focus())] : []),
                on("click", (event) => onPick(room, event.currentTarget)),
              ]}
            >
              <span mix={[styles.tile, roomToPick(room)]} />
              <span mix={styles.roomName}>{names[room]}</span>
            </button>
          </li>
        ))}
      </ul>
    );
  };
}
