import { attrs, createElement, createMixin, css, on, ref, type Handle } from "remix/component";

import { visuallyHidden } from "#remixcn/lib/styles.ts";
import { defineChangeEvent } from "#remixcn/lib/state.ts";
import { button } from "#remixcn/ui/button.tsx";
import type { Boopler, Spot } from "../../state.ts";
import { CheckIcon, PictureIcon } from "./icons.tsx";
import { act } from "./live.ts";
import { behind, large, narrow, onWall } from "./looks.ts";
import { pageOf } from "./shared.tsx";
import { moved, zoomed, type Stage } from "./spot.ts";

/** Somebody has chosen a picture of their own for him, or dropped one. */
export const TakeEvent = defineChangeEvent("boopler:take-picture", (picture: File) => ({
  picture,
}));
/** Somebody wants to see him in it, and to find the right spot. */
export const PlaceEvent = defineChangeEvent("boopler:place-picture", () => ({}));

/** Not every system knows that HEIC is a picture, so it's named here. */
const pictures = "image/*,.heic,.heif";

/** An invisible field for a picture. It lies over what one sees, or beside it. */
export const pictureInput = () => [
  attrs({ type: "file", accept: pictures }),
  on<HTMLInputElement, "change">("change", (event) => {
    // It isn't one of the rooms.
    event.stopPropagation();
    let [picture] = event.currentTarget.files ?? [];
    if (picture) event.currentTarget.dispatchEvent(new TakeEvent(picture));
    // Whoever chooses the same one again means it.
    event.currentTarget.value = "";
  }),
];

const hasFile = ({ dataTransfer }: DragEvent) => dataTransfer?.types.includes("Files") ?? false;

const overRule = css({
  "&[data-over]::after": {
    content: '""',
    position: "absolute",
    zIndex: 1,
    inset: 0,
    borderRadius: "0.95em",
    boxShadow: "inset 0 0 0 0.25em var(--ring)",
    pointerEvents: "none",
  },
});

/** A picture can be dropped on the whole room. Without this, the browser would leave the page and show it. */
const dropped = createMixin<HTMLElement>((handle) => {
  let isOver = false;
  const show = (next: boolean) => {
    if (next === isOver) return;
    isOver = next;
    handle.update();
  };
  return () =>
    createElement(handle.element, {
      "data-over": isOver ? "" : undefined,
      mix: [
        on<HTMLElement, "dragover">("dragover", (event) => {
          if (!hasFile(event)) return;
          event.preventDefault();
          show(true);
        }),
        on<HTMLElement, "dragleave">("dragleave", (event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) show(false);
        }),
        on<HTMLElement, "drop">("drop", (event) => {
          if (!hasFile(event)) return;
          event.preventDefault();
          show(false);
          let [picture] = event.dataTransfer?.files ?? [];
          if (picture) event.currentTarget.dispatchEvent(new TakeEvent(picture));
        }),
      ],
    });
});
export const takesDrops = () => [overRule, dropped()];

const styles = {
  held: css({
    cursor: "grab",
    touchAction: "none",
    outline: 0,
    "&:active": { cursor: "grabbing" },
    "&:focus-visible::after": {
      content: '""',
      position: "absolute",
      inset: "0.25em",
      borderRadius: "0.7em",
      boxShadow: "0 0 0 2px var(--ring), inset 0 0 0 2px var(--background)",
    },
  }),
  placing: css({
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "0.8em 1.5em",
    width: "100%",
    [narrow]: { flexDirection: "column", alignItems: "stretch" },
  }),
  text: css({ minWidth: 0, padding: "0.35em 0.75em 0.45em" }),
  says: css({ display: "block", fontSize: "1.9em", ...large, lineHeight: 1.1 }),
  line: css({
    display: "block",
    marginTop: "0.25em",
    color: "var(--secondary-foreground)",
    fontSize: "1em",
    textWrap: "pretty",
  }),
  end: css({
    display: "flex",
    flex: "none",
    alignItems: "center",
    gap: "1em",
    padding: "0 0.35em",
    [narrow]: { justifyContent: "space-between" },
  }),
  other: css({
    position: "relative",
    "&:has(:focus-visible)": { outline: "2px solid var(--ring)", outlineOffset: "2px" },
  }),
  unseen: css(visuallyHidden),
};

type Point = Pick<PointerEvent, "clientX" | "clientY">;
const apart = (a: Point, b: Point) =>
  Math.max(20, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY));

/** For each key, how the picture moves. */
const steps: Record<string, [right: number, down: number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};
const zooms: Record<string, number> = { "+": 1.1, "=": 1.1, "-": 1 / 1.1 };
const stepPx = 24;

const isSame = (a: Spot, b: Spot) => a.x === b.x && a.y === b.y && a.zoom === b.zoom;

/**
 * What's behind him. While somebody looks for the right spot of their own picture, it follows the mouse, one or two fingers, the wheel and
 * the keys.
 */
export function Behind(handle: Handle<{ boopler: Boopler; isPlacing: boolean }>) {
  /** Where it is already, while the program doesn't know it yet. */
  let mine: { name: string; spot: Spot } | undefined;
  let saving: ReturnType<typeof setTimeout> | undefined;
  let fingers = new Map<number, Point>();
  handle.signal.addEventListener("abort", () => clearTimeout(saving));

  function put(wall: HTMLElement, change: (stage: Stage, spot: Spot) => Spot) {
    let { id, picture } = handle.props.boopler;
    if (!picture) return;
    let stage: Stage = {
      wide: wall.clientWidth,
      high: wall.clientHeight,
      up: Number.parseFloat(getComputedStyle(wall, "::before").top),
      ratio: picture.ratio,
    };
    let spot = change(stage, mine?.spot ?? picture.spot);
    mine = { name: picture.name, spot };
    void handle.update();
    clearTimeout(saving);
    saving = setTimeout(() => void act({ do: "place", id, spot }), 150);
  }

  const hold = [
    styles.held,
    on<HTMLElement, "pointerdown">("pointerdown", (event) => {
      if (event.button !== 0 || fingers.size > 1) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      fingers.set(event.pointerId, event);
    }),
    on<HTMLElement, "pointermove">("pointermove", (event) => {
      let before = fingers.get(event.pointerId);
      if (!before) return;
      fingers.set(event.pointerId, event);
      let [, other] = [...fingers].find(([id]) => id !== event.pointerId) ?? [];
      // What's between two fingers moves half as far as one of them.
      let share = other ? 2 : 1;
      put(event.currentTarget, (stage, spot) => {
        let right = (event.clientX - before.clientX) / share;
        let down = (event.clientY - before.clientY) / share;
        let next = moved(stage, spot, right, down);
        return other ? zoomed(stage, next, apart(event, other) / apart(before, other)) : next;
      });
    }),
    on<HTMLElement, "lostpointercapture">("lostpointercapture", (event) => {
      fingers.delete(event.pointerId);
    }),
    on<HTMLElement, "wheel">("wheel", (event) => {
      event.preventDefault();
      // Firefox may count lines. And two fingers on a trackpad come as small turns of the wheel with the control key.
      let turn = event.deltaY * (event.deltaMode === 1 ? 20 : 1) * (event.ctrlKey ? 8 : 1);
      put(event.currentTarget, (stage, spot) => zoomed(stage, spot, Math.exp(-turn / 900)));
    }),
    on<HTMLElement, "keydown">("keydown", (event) => {
      let step = steps[event.key];
      let zoom = zooms[event.key];
      if ((!step && !zoom) || event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault();
      put(event.currentTarget, (stage, spot) =>
        step
          ? moved(stage, spot, step[0] * stepPx, step[1] * stepPx)
          : zoomed(stage, spot, zoom ?? 1),
      );
    }),
    ref((wall: HTMLElement, signal: AbortSignal) => {
      wall.focus({ preventScroll: true });
      // Only Safari on a Mac tells two fingers on a trackpad like this. Otherwise, it would zoom the whole page.
      let before = 1;
      wall.addEventListener(
        "gesturestart",
        (event) => {
          event.preventDefault();
          before = 1;
        },
        { signal },
      );
      wall.addEventListener(
        "gesturechange",
        (event) => {
          event.preventDefault();
          let { scale = 1 } = event as Event & { scale?: number };
          let by = scale / before;
          before = scale;
          put(wall, (stage, spot) => zoomed(stage, spot, by));
        },
        { signal },
      );
    }),
  ];

  return () => {
    let { boopler, isPlacing } = handle.props;
    let { own } = pageOf(handle).text;
    let { picture } = boopler;
    if (mine && (mine.name !== picture?.name || isSame(mine.spot, picture.spot))) mine = undefined;
    let look = [onWall.wall, behind(boopler, { spot: mine?.spot })];
    if (!isPlacing || !picture?.isUsed) return <span key="wall" mix={look} />;
    // It takes keys that a page usually has for something else. That's what this role is for.
    let keys = attrs({
      role: "application",
      tabIndex: 0,
      "aria-label": `${own.place} ${own.keys}`,
    });
    return <span key="held" mix={[look, hold, keys]} />;
  };
}

/** Lies on the wall while somebody looks for the right spot. */
export function Placing(handle: Handle<{ isTaking: boolean }>) {
  return () => {
    let { isTaking } = handle.props;
    let { him, own } = pageOf(handle).text;
    return (
      <div mix={styles.placing}>
        <p mix={styles.text}>
          <strong mix={styles.says}>{own.place}</strong>
          <small mix={styles.line}>
            {own.zoom} {own.stays}
          </small>
        </p>
        <div mix={styles.end}>
          <label mix={[button({ variant: "secondary" }), styles.other]}>
            <input disabled={isTaking} mix={[pictureInput(), styles.unseen]} />
            <PictureIcon />
            {isTaking ? him.connecting : own.other}
          </label>
          <button type="submit" mix={button()}>
            <CheckIcon />
            {him.done}
          </button>
        </div>
      </div>
    );
  };
}
