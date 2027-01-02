import { css, on, type Handle } from "remix/component";

import { mergeStyles, type Styles } from "#remixcn/lib/styles.ts";
import { button } from "#remixcn/ui/button.tsx";
import type { Adding as Step, Quarters } from "../../../../shared/adding/steps.ts";
import type { Texts } from "../../locales/en.ts";
import { colors, rooms, type Boopler, type NewOne } from "../../state.ts";
import { CheckIcon } from "./icons.tsx";
import { Light } from "./light.tsx";
import { act } from "./live.ts";
import { inRoom, large, narrow, onWall, panelStyles, roomStyles, view } from "./looks.ts";
import { fingertip, Parts, RoomTiles } from "./picks.tsx";
import { OpenEvent, pageOf } from "./shared.tsx";

/** Connecting takes less than the blink of an eye. For this long at least, people see that something happens. */
const connectingMs = 900;
/** For how long he shows his color each time. The real one does the same. */
const shownMs = 1_600;
/** Whoever clicks right when the pictures come meant a room, which was there a moment ago. */
const tooSoonMs = 600;

/** Such as "green", for the light in his ring. */
function colorName({ color }: Boopler, text: Texts) {
  let [name] = Object.entries(colors).find(([, one]) => one === color) ?? [];
  return name && text.colors[name as keyof typeof colors].toLowerCase();
}

const buttons: Styles = {
  display: "flex",
  flex: "none",
  alignItems: "center",
  justifyContent: "flex-end",
  gap: "0.6em",
  padding: "0 0.35em",
};

export const styles = {
  /** Over whatever is open. His own room looks the same, so the last step is only a change of words. */
  adding: css(
    mergeStyles(roomStyles, {
      zIndex: 1,
      // He makes room for the walls.
      [narrow]: { "&[data-asking]": { "--up": "25%" } },
    }),
  ),
  moves: css({ [narrow]: { "--moving": "300ms", transition: "top var(--moving) ease" } }),
  /** With the question, every wall that he could hang on is below it. */
  panel: css(
    mergeStyles(panelStyles, {
      "&[data-open]": {
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr) auto",
        alignItems: "baseline",
        gap: "0 1.5em",
        padding: "0.9em 0.75em 0.9em",
      },
    }),
  ),
  text: css({ display: "block", minWidth: 0, padding: "0.35em 0.75em 0.45em" }),
  says: css({ display: "block", fontSize: "1.9em", ...large, lineHeight: 1.1 }),
  line: css({
    display: "block",
    maxWidth: "32em",
    marginTop: "0.2em",
    color: "var(--secondary-foreground)",
    fontSize: "1em",
    textWrap: "pretty",
  }),
  end: css(buttons),
  dark: css(
    mergeStyles(buttons, {
      [narrow]: { gridColumn: "1 / -1", order: 1, justifySelf: "end", marginTop: "0.4em" },
    }),
  ),
};

function titleFor({ step }: Step, { adding: words, him }: Texts, color?: string) {
  switch (step) {
    case "asking":
      return words.isYours;
    case "connecting":
      return him.connecting;
    case "which":
      return words.looksLike;
    case "connected":
      return color ? words.glows(color) : words.where;
    default:
      return words.press;
  }
}

function lineFor(step: Step, { adding: words }: Texts) {
  if (step.step === "asking") return words.number(step.one.label);
  if (step.step === "connecting" || step.step === "connected") return undefined;
  if (step.step === "which") return words.compare;
  if (step.problem) return words.problems[step.problem];
  return step.step === "found" ? words.found(step.found.length) : words.looking;
}

/**
 * Everything between "Add a Boopler" and the first conversation: press him, and say where he lives. He hangs on the wall the whole
 * time, just as in his own room later, and his ring does what the real one does.
 */
export function Adding(handle: Handle<{ adding: NewOne }>) {
  let pressedAt = 0;
  let isAsking = false;
  /** When the pictures came that he gets compared with. */
  let comparedAt = 0;
  /** The last time that he showed his color. */
  let glow = 0;
  let glowAt = 0;
  let wait: ReturnType<typeof setTimeout> | undefined;
  handle.signal.addEventListener("abort", () => clearTimeout(wait));

  /** Somebody comes back to the page, so the new one glows again. */
  function look() {
    if ("id" in handle.props.adding) void act({ do: "look" });
  }
  handle.queueTask(() => window.addEventListener("focus", look, { signal: handle.signal }));

  /** Only the program knows which picture is right. */
  function compared(quarters: Quarters | 0) {
    if (performance.now() > comparedAt + tooSoonMs) void act({ do: "looks-like", quarters });
  }

  /** The program renders the page as well, but only a browser shows it for a while. So this is a task, which only runs there. */
  const later = (ms: number) =>
    handle.queueTask(() => {
      clearTimeout(wait);
      wait = setTimeout(() => void handle.update(), ms);
    });

  /** What the page shows, which can be a moment behind what's true. */
  function shown(): Step {
    let { adding } = handle.props;
    let now = performance.now();
    if (adding.glow !== glow) {
      glow = adding.glow;
      glowAt = now;
    }
    if (adding.step !== "which") comparedAt = 0;
    if (adding.step === "connecting") {
      pressedAt ||= now;
      return adding;
    }
    if (adding.step !== "connected" && adding.step !== "which") {
      pressedAt = 0;
      isAsking = false;
      return adding;
    }
    // A page that has only just been opened didn't see the press.
    let left = pressedAt ? pressedAt + connectingMs - now : 0;
    if (left > 0) {
      later(left);
      return { step: "connecting" };
    }
    if (adding.step === "which") {
      comparedAt ||= now;
      return adding;
    }
    // The first time, he had to wait for the question.
    if (!isAsking) glowAt = now;
    isAsking = true;
    if (glowAt + shownMs > now) later(glowAt + shownMs - now);
    return adding;
  }

  return () => {
    let { adding } = handle.props;
    let { state, text } = pageOf(handle);
    let { booplers } = state;
    let step = shown();
    // He can be in the list already while the page still shows how he connects.
    let him = "id" in adding ? booplers.find(({ id }) => id === adding.id) : undefined;
    let isThere = step.step === "connected";
    let isPeach = step.step === "connecting" || step.step === "asking";
    let isGlowing = isThere && adding.glow > 0;
    let isShown = isGlowing && performance.now() < glowAt + shownMs;
    // People look at the one in their hand before they click.
    let color = isGlowing && him?.isConnected ? colorName(him, text) : undefined;
    let isPress = step.step === "looking" || step.step === "found";
    let free = rooms.find((room) => booplers.every((one) => one.room !== room)) ?? "livingRoom";
    let line = lineFor(step, text);

    return (
      <section
        data-asking={isThere ? "" : undefined}
        data-light={isPeach ? "connecting" : isShown ? "listening" : undefined}
        style={him && { "--light": him.color }}
        aria-label={text.add}
        mix={[view(true), styles.adding]}
      >
        <span mix={[onWall.wall, styles.moves, inRoom(him?.room ?? free)]} />
        {step.step === "which" ? (
          <Parts key="parts" words={text.adding} onPick={compared} />
        ) : (
          <div key="him" mix={[onWall.him, styles.moves, ...(isPress ? [fingertip] : [])]}>
            <Light />
          </div>
        )}
        <div data-open={isThere ? "" : undefined} mix={styles.panel}>
          <output mix={styles.text}>
            <strong mix={styles.says}>{titleFor(step, text, color)}</strong>
            {line && <small mix={styles.line}>{line}</small>}
          </output>
          {him && color && (
            <div key="dark" mix={styles.dark}>
              <button
                key="is-dark"
                type="button"
                mix={[
                  button({ variant: "secondary" }),
                  on("click", () => void act({ do: "looks-like", quarters: 0 })),
                ]}
              >
                {text.adding.isDark}
              </button>
            </div>
          )}
          {him && step.step === "connected" && (
            <RoomTiles
              key="rooms"
              names={text.rooms}
              onPick={(room, tile) => {
                // One click, and he hangs there. If more of them wait, the next one is up.
                void act({ do: "change", id: him.id, room });
                if (step.waiting > 0) void act({ do: "add" });
                else tile.dispatchEvent(new OpenEvent(him.id));
              }}
            />
          )}
          {step.step === "which" && (
            <div key="none" mix={styles.end}>
              <button
                key="none-of-them"
                type="button"
                mix={[button({ variant: "secondary" }), on("click", () => compared(0))]}
              >
                {text.adding.noneOfThem}
              </button>
            </div>
          )}
          {step.step === "asking" && (
            <div key="answers" mix={styles.end}>
              <button
                key="no"
                type="button"
                mix={[
                  button({ variant: "secondary" }),
                  on("click", () => void act({ do: "stop-adding" })),
                ]}
              >
                {text.adding.no}
              </button>
              <button
                key="yes"
                type="button"
                mix={[button(), on("click", () => void act({ do: "add" }))]}
              >
                <CheckIcon />
                {text.adding.yes}
              </button>
            </div>
          )}
          {isPress && (
            <div key="stop" mix={styles.end}>
              <button
                key="never-mind"
                type="button"
                mix={[
                  button({ variant: "secondary" }),
                  on("click", () => void act({ do: "stop-adding" })),
                ]}
              >
                {text.adding.stop}
              </button>
            </div>
          )}
        </div>
      </section>
    );
  };
}
