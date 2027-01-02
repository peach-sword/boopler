import { on, ref, type Handle } from "remix/component";

import { button } from "#remixcn/ui/button.tsx";
import type { Farewell } from "../../state.ts";
import { styles } from "./adding.tsx";
import { CheckIcon } from "./icons.tsx";
import { Light } from "./light.tsx";
import { act } from "./live.ts";
import { inRoom, onWall, view } from "./looks.ts";
import { fingertip } from "./picks.tsx";
import { pageOf } from "./shared.tsx";
import { nameOf } from "./side.tsx";

/**
 * Somebody has removed him. He forgets everything as soon as he hears it, and only he can forget the Wi-Fi. So if he sleeps, the page asks to press him
 * once. It looks like adding one, because people do the same with him.
 */
export function Leaving(handle: Handle<{ leaving: Farewell }>) {
  return () => {
    let { id, isAwake, room, says } = handle.props.leaving;
    let { text } = pageOf(handle);
    let { leaving: words } = text;
    let isOver = says !== "nothing";
    let isComing = !isOver && isAwake;
    let isPress = !isOver && !isAwake;
    let { line, title } = words[says];

    return (
      <section
        data-light={isComing ? "connecting" : undefined}
        aria-label={text.him.remove}
        mix={[view(true), styles.adding]}
      >
        <span mix={[onWall.wall, inRoom(room)]} />
        <div mix={[onWall.him, ...(isPress ? [fingertip] : [])]}>
          <Light />
        </div>
        <div mix={styles.panel}>
          <output mix={styles.text}>
            {/* Somebody with several of them has to know which one it is. */}
            <small mix={styles.line}>{nameOf(handle.props.leaving, text)}</small>
            <strong mix={styles.says}>{isComing ? text.him.connecting : title}</strong>
            {!isComing && <small mix={styles.line}>{line}</small>}
          </output>
          {!isComing && (
            <div key={isOver ? "done" : "later"} mix={styles.end}>
              <button
                type="button"
                mix={[
                  button({ variant: isOver ? "default" : "secondary" }),
                  // The button that was pressed before is gone.
                  ref((node: HTMLButtonElement) => node.focus()),
                  on("click", () => void act({ do: "close-farewell", id })),
                ]}
              >
                {isOver && <CheckIcon />}
                {isOver ? text.him.done : words.later}
              </button>
            </div>
          )}
        </div>
      </section>
    );
  };
}
