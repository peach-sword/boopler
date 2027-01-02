/**
 * What moves in his ring, for everything on the page that draws it. How the light itself looks comes from the real ring: `scripts/ring.py`
 * knows how each LED shines through the plastic, and makes pictures of that. The class `his-light` in `app.css` gives them a color.
 */

/** How many LEDs he has around his button. */
export const ledCount = 15;

/** Where an LED is, in degrees, clockwise from the top. One of them is at the very bottom, above the USB port. */
export const angleOf = (led: number) => ((led + 0.5) * 360) / ledCount;

/**
 * While he connects, a light runs around him like the loading circle of a video player, with a soft head and a long tail. This is how bright it
 * is, from 0 to 1, so many degrees clockwise from its head. Behind the head, `degrees` are negative.
 */
export function arcAt(degrees: number) {
  let ahead = ((degrees % 360) + 360) % 360;
  let tail = Math.max(0, 1 - (360 - ahead) / 285) ** 1.5;
  let head = Math.max(0, 1 - ahead / 24) ** 1.3;
  return Math.max(tail, head);
}

/** The plastic spreads each LED, so what one sees of the arc is softer: its average over so many degrees to both sides, like a bell. */
function softly(degrees: number) {
  let sum = 0;
  let whole = 0;
  for (let away = -45; away <= 45; away += 3) {
    let share = Math.exp(-(away ** 2) / (2 * 14 ** 2));
    sum += share * arcAt(degrees + away);
    whole += share;
  }
  return sum / whole;
}

/** The brightest place isn't the head itself, but just behind it. */
const brightest = Math.max(...Array.from({ length: 60 }, (_, n) => softly(-n)));

/** Only the first quarters of his ring, from the top on, clockwise. With all four there's nothing to hide. */
export const partMask = (quarters: number) =>
  quarters < 4
    ? `conic-gradient(black ${quarters * 25 - 1}%, transparent ${quarters * 25 + 2}% 97%, black)`
    : "none";

/** How much of a light one sees so many degrees beside it. The plastic spreads each of them, but two dark ones between them stay dark. */
const spread = (degrees: number) => Math.exp(-(degrees ** 2) / (2 * 9 ** 2));

/**
 * While he counts presses: every third of his lights around the whole ring, from the one at the bottom on, then the next one clockwise of each, then
 * all of them. It's the same as `countedLights()` in `shared/puck-light.ts`, which the browser doesn't load.
 */
export const isCounted = (led: number, count: number) =>
  (led - Math.floor(ledCount / 2) + ledCount) % 3 < count;
export const countMask = (count: number) =>
  count >= 3
    ? "none"
    : `conic-gradient(${Array.from({ length: 121 }, (_, n) => {
        let level = 0;
        for (let led = 0; led < ledCount; led += 1) {
          let away = Math.abs(n * 3 - angleOf(led));
          if (isCounted(led, count)) level += spread(Math.min(away, 360 - away));
        }
        return `rgb(0 0 0 / ${Math.min(1, level).toFixed(3)})`;
      }).join(", ")})`;

/**
 * The arc as a mask, over a picture in which the whole ring shines. Its head is at the top, or at the angle `--turn`. Turning it is all a
 * browser has to do for each frame.
 */
export const arcMask = `conic-gradient(from var(--turn, 0deg), ${Array.from(
  { length: 61 },
  // An eye still sees much of a light that is half as strong.
  (_, n) => `rgb(0 0 0 / ${((softly(n * 6) / brightest) ** 0.62).toFixed(3)})`,
).join(", ")})`;
