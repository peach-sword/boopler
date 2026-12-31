import { createRoot, css, on, type Handle } from "remix/component";

import { button } from "#remixcn/ui/button.tsx";
import type { BatteryNow } from "../../../shared/v3-words.ts";
import { Light } from "../../app/actions/public/light.tsx";
import { partMask } from "../../app/actions/public/light-ring.ts";
import { large, unseen } from "../../app/actions/public/looks.ts";
import { WithPictures } from "../../app/actions/public/shared.tsx";
import { isLowBattery, lowBatteryBlinkMs } from "../../app/state.ts";
import { servePhone } from "../bridge.ts";
import { Trouble } from "../trouble.ts";
import { CloseIcon } from "../page/icons.tsx";
import { getPictures } from "../page/pictures.ts";
import { reachHim } from "./far.ts";
import { createMemory } from "./memory.ts";
import { createNewOne, type Look } from "./new-one.ts";
import { pretendPhone } from "./phone.ts";
import { createSpeaker } from "./speaker.ts";

/** What may go wrong. Everything else goes well. */
const whatIfs = {
  key: "OpenAI doesn't take the key",
  wifi: "The Wi-Fi password is wrong",
  deaf: "He doesn't hear the phone",
  headphones: "The phone plays into headphones",
  internet: "The Wi-Fi has no internet",
  lowBattery: "His battery is nearly empty (4%)",
} as const;
type WhatIf = keyof typeof whatIfs;

const styles = {
  table: css({
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "center",
    gap: "min(7em, 6vw)",
    minHeight: "100%",
    padding: "1.5em",
  }),
  phone: css({
    position: "relative",
    flex: "none",
    width: "calc(390px * var(--scale))",
    height: "calc(844px * var(--scale))",
    borderRadius: "calc(56px * var(--scale))",
    background: "#000",
    boxShadow: "0 0 0 0.7em #1b1a19, 0 0 0 0.78em #4a4845, 0 2.5em 4em -1.5em rgb(40 30 20 / 0.45)",
    overflow: "hidden",
    "--scale": "min(1, (100vh - 4.5em) / 844px)",
    "& > iframe": {
      width: 390,
      height: 844,
      border: 0,
      transformOrigin: "0 0",
      transform: "scale(calc(min(1, (100vh - 4.5em) / 844px)))",
    },
  }),
  /** What every iPhone shows at the top. */
  status: css({
    position: "absolute",
    inset: "0 0 auto",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    width: 390,
    height: 54,
    padding: "0.5rem 2.2rem 0 3rem",
    transformOrigin: "0 0",
    transform: "scale(calc(min(1, (100vh - 4.5em) / 844px)))",
    font: "600 1.05rem system-ui",
    pointerEvents: "none",
    "&::before": {
      content: '""',
      position: "absolute",
      top: 11,
      left: "50%",
      width: 122,
      height: 35,
      borderRadius: 20,
      background: "#000",
      translate: "-50%",
    },
    "&::after": {
      content: '""',
      width: 24,
      height: 12,
      borderRadius: 4,
      background: "currentColor",
    },
  }),
  hand: css({
    display: "grid",
    justifyItems: "center",
    gap: "1.2em",
    width: "21em",
    textAlign: "center",
    textWrap: "balance",
  }),
  /** As large as he can be next to a real phone. */
  alone: css({ width: "30em", fontSize: "1.15em", "& > button": { "--puck": "20em" } }),
  him: css({
    "--puck": "13em",
    position: "relative",
    width: "var(--puck)",
    height: "var(--puck)",
    margin: "4em 0 3.4em",
    borderRadius: "50%",
    transition: "scale 90ms ease",
    "&:active": { scale: 0.985 },
  }),
  title: css({ fontSize: "1.9em", ...large }),
  quiet: css({ color: "var(--secondary-foreground)" }),
  ifs: css({
    display: "grid",
    gap: "0.5em",
    justifyItems: "start",
    color: "var(--secondary-foreground)",
  }),
  links: css({ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: "0.3em 1.4em" }),
  sheet: css({
    position: "absolute",
    inset: "auto 2.2% 1.1%",
    display: "grid",
    justifyItems: "center",
    gap: "0.7em",
    padding: "1.5em 1.4em 1.4em",
    borderRadius: "calc(40px * min(1, (100vh - 4.5em) / 844px))",
    background: "light-dark(#fff, #1c1c1e)",
    font: "400 1em system-ui",
    textAlign: "center",
    translate: "0 110%",
    visibility: "hidden",
    transition: "translate 420ms cubic-bezier(0.2, 0.9, 0.3, 1), visibility 0s 420ms",
    "&[data-open]": {
      translate: "0 0",
      visibility: "visible",
      transition: "translate 420ms cubic-bezier(0.2, 0.9, 0.3, 1)",
    },
    "& > b": { fontSize: "1.45em", fontWeight: 600 },
  }),
  sheetHim: css({
    "--puck": "7em",
    position: "relative",
    width: "var(--puck)",
    height: "var(--puck)",
    margin: "2.6em 0 2.2em",
  }),
  close: css({
    position: "absolute",
    top: "1.1em",
    right: "1.1em",
    display: "grid",
    placeItems: "center",
    width: "2em",
    height: "2em",
    borderRadius: "50%",
    background: "light-dark(#eee, #333)",
    color: "light-dark(#666, #aaa)",
  }),
  setUp: css({
    width: "100%",
    padding: "0.85em",
    borderRadius: "0.9em",
    background: "#0a7aff",
    color: "#fff",
    font: "600 1.05em system-ui",
  }),
};

function ringOf(look: Look) {
  switch (look.shows) {
    case "nothing":
      return {};
    case "connecting":
      return { "data-light": "connecting" };
    case "holding":
      return {
        "data-light": "part",
        style: { "--part": partMask(look.full * 4), "--light": "var(--connecting)" },
      };
    case "part":
      return { "data-light": "part", style: { "--part": partMask(look.quarters) } };
    case "picture":
      return {
        "data-light": "part",
        style: { "--part": partMask(look.quarters), "--light": look.isWhite ? "#fff" : "#3b82f6" },
      };
    case "home":
    case "listening":
      return { "data-light": "listening" };
    case "low-battery":
      return { "data-light": "low-battery" };
    case "doubt":
      return { "data-light": "listening", style: { "--light": "#e0301e" } };
  }
}

const parts = ["None", "A quarter", "Half", "Three quarters", "All"];

/** The same in words, for people who don't see his ring. */
function wordsOf(look: Look) {
  switch (look.shows) {
    case "nothing":
      return "His ring is off.";
    case "connecting":
      return "A light runs around his ring.";
    case "holding":
      return look.full === 0 ? "His ring is empty." : look.full === 1 ? "His ring is full." : "";
    case "part":
    case "picture":
      return `${parts[look.quarters]} of his ring is lit.`;
    case "home":
      return "His ring lights up once around.";
    case "listening":
      return "All of his ring glows. He's listening.";
    case "low-battery":
      return "His ring blinks red three times because his battery is low.";
    case "doubt":
      return "His ring is red.";
  }
}

/** He'd have a conversation now. Here his ring only shows it for a moment. */
const talkMs = 4_000;
let talk: ReturnType<typeof setTimeout> | undefined;
let lowBlink: ReturnType<typeof setTimeout> | undefined;
function finishTalk() {
  clearTimeout(talk);
  clearTimeout(lowBlink);
  if (isLowBattery(practiceBattery())) {
    show({ shows: "low-battery" });
    let isReduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    lowBlink = setTimeout(() => show({ shows: "nothing" }), lowBatteryBlinkMs(isReduced) + 40);
  } else show({ shows: "nothing" });
}
function hush() {
  clearTimeout(talk);
  clearTimeout(lowBlink);
  show({ shows: "nothing" });
}

const speaker = createSpeaker();
let isWrong: Record<WhatIf, boolean> = {
  key: false,
  wifi: false,
  deaf: false,
  headphones: false,
  internet: false,
  lowBattery: false,
};
const practiceBattery = (): BatteryNow =>
  isWrong.lowBattery ? { percent: 4, isCharging: false } : { percent: 82, isCharging: false };
let update = () => {};
let look: Look = { shows: "nothing" };
let sheet: { tap(): void; close(): void } | undefined;
/** Each one is a page of its own. */
let phones = 1;

function show(next: Look) {
  look = next;
  update();
}

const onThePage = () =>
  createNewOne({
    number: "7K2M-4F9Q",
    memory: createMemory(),
    networks: async () => ["Home", "Home (guests)", "Somebody else's"],
    async join() {
      await new Promise((resolve) => setTimeout(resolve, 1_600));
      return isWrong.wifi ? "wrong-password" : "joined";
    },
    reachesOpenAi: async () => !isWrong.internet,
    battery: practiceBattery,
    onLook: show,
    onSound: (kind) => speaker.notes(kind),
    onTalk() {
      clearTimeout(lowBlink);
      show({ shows: "listening" });
      clearTimeout(talk);
      talk = setTimeout(finishTalk, talkMs);
    },
    onHush: hush,
  });

/**
 * With the address that a terminal shows, it's the one in there, and one can really talk to him. With `phone=real` in it, somebody has a real phone in
 * their hand.
 */
const address = new URLSearchParams(location.search);
const port = address.get("him");
const isRealPhone = address.get("phone") === "real";
const him = port
  ? await reachHim(Number(port), location.hash.slice(1), show).catch(() => {
      document.body.textContent = "He isn't there. Open the address that his terminal shows.";
      throw new Error("nobody's there");
    })
  : onThePage();
const possible = (Object.keys(whatIfs) as WhatIf[]).filter(
  (one) => !port || (one !== "wifi" && one !== "internet"),
);

const { change, phone } = pretendPhone({
  him,
  play: speaker.play,
  isTooLoud: () => isWrong.deaf,
  wearsHeadphones: () => isWrong.headphones,
  isKeyRight: () => !isWrong.key,
  askToSetUp: (signal) =>
    new Promise((resolve, reject) => {
      let end = (then: () => void) => () => {
        sheet = undefined;
        update();
        then();
      };
      sheet = { tap: end(resolve), close: end(() => reject(new Trouble("closed"))) };
      signal.addEventListener(
        "abort",
        end(() => reject(signal.reason)),
        { once: true },
      );
      update();
    }),
});

/** The app's page is the only one in here. */
const page = () => document.querySelector("iframe")?.contentWindow;
const served = servePhone(phone, (text) => page()?.postMessage(text, "*"));
window.addEventListener("message", ({ data, source }) => {
  if (typeof data === "string" && source === page()) void served.hear(data);
});

function takeAnotherPhone(isSomebodyElses: boolean) {
  change(isSomebodyElses);
  phones += 1;
  update();
}
const phoneLinks = [
  { says: "Take a new phone of yours", does: () => takeAnotherPhone(false) },
  { says: "Take somebody else's phone", does: () => takeAnotherPhone(true) },
  { says: "Begin again", does: () => location.reload() },
];

function Table(handle: Handle) {
  update = () => void handle.update();
  return () => (
    <WithPictures pictures={getPictures()}>
      <main mix={styles.table}>
        {!isRealPhone && (
          <div mix={styles.phone}>
            <iframe
              key={phones}
              src="app.html"
              title="The phone's app"
              sandbox="allow-forms allow-scripts"
              // The page may open the keyboard by itself, as in the native app.
              allow="focus-without-user-activation"
            />
            <div aria-hidden="true" mix={styles.status}>
              9:41
            </div>
            <div data-open={sheet ? "" : undefined} mix={styles.sheet}>
              <button
                type="button"
                aria-label="Close"
                mix={[styles.close, on("click", () => sheet?.close())]}
              >
                <CloseIcon />
              </button>
              <b>Boopler</b>
              <div mix={styles.sheetHim}>
                <Light />
              </div>
              <button type="button" mix={[styles.setUp, on("click", () => sheet?.tap())]}>
                Set Up
              </button>
            </div>
          </div>
        )}
        <div mix={[styles.hand, isRealPhone && styles.alone]}>
          <button
            type="button"
            aria-label="Press the Boopler"
            aria-describedby="his-ring"
            {...ringOf(look)}
            mix={[
              styles.him,
              on("pointerdown", (event) => {
                event.currentTarget.setPointerCapture(event.pointerId);
                speaker.wake();
                him.down();
              }),
              on("pointerup", () => him.up()),
              on("pointercancel", () => him.up()),
              // The keyboard only knows clicks.
              on("click", (event) => {
                if (event.detail === 0) him.press();
              }),
            ]}
          >
            <Light />
          </button>
          <output id="his-ring" mix={unseen}>
            {wordsOf(look)}
          </output>
          <h1 mix={styles.title}>The one in your hand.</h1>
          <p>
            Press him when the phone says so.
            {port && " After that, press him and talk to him."}
          </p>
          <p mix={styles.quiet}>
            To make him new, hold him until his ring is full, and then again until it's empty.
          </p>
          <div mix={styles.ifs}>
            {(isRealPhone ? [] : possible).map((one) => (
              <label key={one}>
                <input
                  type="checkbox"
                  checked={isWrong[one]}
                  mix={on("change", (event) => {
                    isWrong[one] = event.currentTarget.checked;
                    update();
                  })}
                />{" "}
                {whatIfs[one]}
              </label>
            ))}
          </div>
          <div mix={styles.links}>
            {[
              { says: "Let him fall asleep", does: () => him.sleep() },
              ...(isRealPhone ? [] : phoneLinks),
            ].map(({ does, says }) => (
              <button
                key={says}
                type="button"
                mix={[button({ variant: "link" }), on("click", does)]}
              >
                {says}
              </button>
            ))}
          </div>
        </div>
      </main>
    </WithPictures>
  );
}

createRoot(document.body).render(<Table />);
