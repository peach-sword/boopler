import type { Spot } from "../../state.ts";

/** The part of the window that a picture covers, in pixels, and the picture's shape. */
export interface Stage {
  wide: number;
  high: number;
  /** How far he hangs from the top. From the left, he's in the middle. */
  up: number;
  /** The picture's width, compared with its height. */
  ratio: number;
}

/** So many times larger than necessary, and one sees more dots than picture. */
const mostZoom = 6;

const between = (low: number, value: number, high: number) => Math.min(high, Math.max(low, value));
const round = (value: number) => Number(value.toFixed(4));

/** The picture's width when it only just covers everything. */
const leastWide = ({ high, ratio, wide }: Stage) => Math.max(wide, high * ratio);

/** How wide it's drawn. The styles in `scenery` (`looks.ts`) come to the same result. */
function drawnWide(stage: Stage, { x, y, zoom }: Spot) {
  let { high, ratio, up, wide } = stage;
  return Math.max(
    zoom * leastWide(stage),
    wide / 2 / Math.min(x, 1 - x),
    ratio * Math.max(up / y, (high - up) / (1 - y)),
  );
}

/** The nearest spot that he can have while the picture is this wide, so it still covers everything. */
function near({ high, ratio, up, wide }: Stage, x: number, y: number, width: number) {
  let height = width / ratio;
  let side = wide / 2 / width;
  return {
    x: round(between(side, x, 1 - side)),
    y: round(between(up / height, y, 1 - (high - up) / height)),
  };
}

/** Somebody drags it. At its edges it grows instead of stopping, so he can get in front of every spot. */
export function moved(stage: Stage, spot: Spot, right: number, down: number): Spot {
  let width = drawnWide(stage, spot);
  let x = spot.x - right / width;
  let y = spot.y - (down * stage.ratio) / width;
  return { ...near(stage, x, y, mostZoom * leastWide(stage)), zoom: spot.zoom };
}

/** It gets larger or smaller around him. */
export function zoomed(stage: Stage, spot: Spot, by: number): Spot {
  let least = leastWide(stage);
  let zoom = round(between(1, (drawnWide(stage, spot) / least) * by, mostZoom));
  return { ...near(stage, spot.x, spot.y, zoom * least), zoom };
}
