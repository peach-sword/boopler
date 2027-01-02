import { css, on, ref, type Handle } from "remix/component";

import type { FailureCode } from "../../../../shared/v3-protocol.ts";
import { mergeStyles, type Styles } from "#remixcn/lib/styles.ts";
import { button } from "#remixcn/ui/button.tsx";
import { input } from "#remixcn/ui/input.tsx";
import { radioGroup } from "#remixcn/ui/radio-group.tsx";
import type { Texts } from "../../locales/en.ts";
import {
  colors,
  limits,
  lowBatteryBlinkMs,
  onlyKnowsText,
  thinkingColors,
  type Ai,
  type Boopler,
  type Color,
  type Refusal,
  type State,
} from "../../state.ts";
import { BatteryReadout } from "./battery.tsx";
import { BinIcon, CheckIcon, PencilIcon, PlusIcon, PressIcon } from "./icons.tsx";
import { Light } from "./light.tsx";
import { serviceName } from "./links.tsx";
import { act, givePicture } from "./live.ts";
import { countMask } from "./light-ring.ts";
import {
  byFinger,
  choice,
  inRoom,
  large,
  mini,
  narrow,
  onWall,
  opens,
  panelStyles,
  ringNow,
  ringOf,
  roomStyles,
  thirdsOf,
  unseen,
  view,
} from "./looks.ts";
import { Behind, PlaceEvent, Placing, TakeEvent, takesDrops } from "./own-picture.tsx";
import { Question } from "./question.tsx";
import { pageOf } from "./shared.tsx";
import { Shortcuts } from "./shortcuts.tsx";
import { nameOf } from "./side.tsx";
import { Wrong } from "./signs.tsx";
import { Where } from "./where.tsx";

/** What his ring shows when he's ready, and while he's thinking. When somebody picks a color, it shows it for a moment, as long as the real one does. */
const lights = [
  { of: "color", says: "ready", all: colors, light: "listening", showsMs: 1_600 },
  {
    of: "thinkingColor",
    says: "whileThinking",
    all: thinkingColors,
    light: "thinking",
    showsMs: 2_300,
  },
] as const;
type Shown = (typeof lights)[number];

const masks: Record<number, string> = { 1: countMask(1), 2: countMask(2), 3: countMask(3) };

function primaryStatus({ battery, isMissing, light }: Boopler, { him }: Texts) {
  if (light !== "off") return him[light];
  if (isMissing) return him.dark;
  return battery ? undefined : him.off;
}

export const troubleText = (ai: Ai, code: FailureCode, { trouble: text }: Texts) => {
  if (code === "content-filtered") return text.contentFiltered;
  if (code === "provider-unavailable" || code === "open-timeout")
    return ai === "local" ? text.notHere : text.offline;
  if (code === "usage-stopped") return ai === "chatgpt" ? text.planLimit : text.money;
  // With a plan, there's no key that could be wrong. OpenAI just doesn't allow it everywhere.
  if (ai === "chatgpt" && (code === "account-changed" || code === "activity-unsupported"))
    return text.planClosed;
  return code === "account-changed" ? text.key : text.other;
};

/** Why he doesn't work as he should: something went wrong, he still has no AI, or a service doesn't let him in any more. */
function hintOf({ connections, runsOn: { ai, hearing, keys, trouble } }: State, text: Texts) {
  let { look, serviceClosed, signedOut } = text.trouble;
  if (ai !== "practice" && !keys.includes(ai)) {
    let says = ai === "chatgpt" ? signedOut : text.refusals["key-missing"];
    return { says, look, at: "runs-on" } as const;
  }
  if (onlyKnowsText(ai) && hearing?.step !== "ready")
    return { says: text.trouble.deaf, look, at: "runs-on" } as const;
  if (trouble) return { says: troubleText(ai, trouble.code, text), look, at: "runs-on" } as const;
  if (ai === "practice" && keys.length === 0)
    return { says: text.him.practice, look: text.him.giveAi, at: "runs-on" } as const;
  let one = connections.find(
    ({ forgetsAt, isOn, status }) => status === "signed-out" && (isOn || forgetsAt),
  );
  let name = one && (one.service ? serviceName(one.service, text) : one.name);
  return name && ({ says: serviceClosed(name), look, at: "connections" } as const);
}

const question: Styles = { color: "var(--secondary-foreground)", fontSize: "0.95em" };
/** A phone held sideways: his lights fit beside his name. */
const sideways = "@media (min-width: 36rem) and (max-width: 56rem)";

const styles = {
  room: css(roomStyles),
  panel: css(
    mergeStyles(panelStyles, {
      [sideways]: {
        "&:not([data-open])": { flexDirection: "row", alignItems: "center", gap: "1em" },
      },
    }),
  ),
  hint: css({
    // In a narrow window, what's open reaches up to here.
    "&[data-covered]": { [narrow]: { display: "none" } },
    position: "absolute",
    top: "1em",
    left: "50%",
    display: "flex",
    alignItems: "center",
    gap: "0.6em",
    width: "max-content",
    maxWidth: "calc(100% - 2em)",
    padding: "0.45em 0.5em 0.45em 1.2em",
    translate: "-50%",
    borderRadius: "1.7em",
    background: "var(--popover)",
    boxShadow: "var(--shadow-md)",
    textWrap: "balance",
  }),

  who: css({ minWidth: 0, [sideways]: { flex: "1 1 0" } }),
  /** His name and how he is stand together, and what one can do is apart from that. */
  title: css({
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    gap: "0.1em 0.9em",
    padding: "0.1em 0.6em 0",
    "& > strong": {
      overflow: "hidden",
      fontSize: "1.9em",
      ...large,
      lineHeight: 1.2,
      textOverflow: "ellipsis",
      whiteSpace: "nowrap",
    },
  }),
  acts: css({ display: "flex", flexWrap: "wrap", gap: "0.5em", padding: "0.45em 0.5em 0.2em" }),
  meta: css({ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.3em 0.75em" }),
  status: css({
    display: "block",
    fontSize: "0.95em",
    color: "var(--secondary-foreground)",
    textWrap: "balance",
  }),

  lights: css({
    display: "grid",
    flex: "none",
    [narrow]: { gap: "0.3em" },
    [sideways]: { flex: "0 1 19.3em" },
  }),
  colors: css({
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: "0.35em",
    width: "auto",
    [narrow]: {
      display: "grid",
      gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
      justifyItems: "center",
      gap: 0,
    },
  }),
  when: css({
    marginRight: "0.7em",
    whiteSpace: "nowrap",
    color: "var(--secondary-foreground)",
    fontSize: "0.95em",
    [narrow]: { gridColumn: "1 / -1", justifySelf: "start", margin: "0 0 0 0.75em" },
  }),
  color: css({
    ...choice.around,
    display: "grid",
    placeItems: "center",
    width: "2.9em",
    maxWidth: "100%",
    height: "2.6em",
    borderRadius: "50%",
    [byFinger]: { minHeight: "44px" },
  }),
  dot: css({
    ":where(input:checked) + &": { scale: 1.22 },
    ":where(label:hover > input:not(:checked)) + &": { scale: 1.1 },
  }),

  change: css({ display: "grid", gap: "1.1em", width: "100%", padding: "0.5em 0.6em 0.3em" }),
  placing: css({ width: "100%" }),
  field: css({ display: "grid", gap: "0.4em" }),
  question: css(question),
  /** As large as his name is otherwise. */
  nameInput: css({
    padding: "0.1em 0.45em 0.16em",
    borderRadius: "0.45em",
    fontSize: "1.9em",
    fontWeight: 300,
    letterSpacing: "-0.04em",
  }),
  end: css({
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "0.6em",
  }),

  nobody: css({
    position: "absolute",
    inset: 0,
    display: "grid",
    alignContent: "center",
    justifyItems: "center",
    gap: "0.6em",
    padding: "2em",
    textAlign: "center",
  }),
  nobodyTitle: css({ fontSize: "3.4em", ...large, letterSpacing: "-0.045em" }),
  nobodyLine: css({
    marginBottom: "1em",
    color: "var(--secondary-foreground)",
    fontSize: "1.15em",
  }),
};

/** One Boopler on the wall of his room, just as he is right now. Below him are his name, his battery and his color. */
export function Room(handle: Handle<{ boopler: Boopler; isOpen: boolean }>) {
  let isChanging = false;
  let isSure = false;
  let removal: HTMLButtonElement | undefined;
  let isAtShortcuts = false;
  /** Somebody looks for the right spot of their own picture. */
  let isPlacing = false;
  let isTaking = false;
  let refusal: Refusal | undefined;
  /** Somebody has just picked its color. */
  let shown: Shown | undefined;
  let wait: ReturnType<typeof setTimeout> | undefined;
  /** Plays the 3x red blink once when a conversation ends with battery <= 5% (not charging), never replaying stale ones. */
  let seenBlink = handle.props.boopler.lowBatteryBlink ?? 0;
  let isLowBlink = false;
  let blinkWait: ReturnType<typeof setTimeout> | undefined;
  const stopBlink = () => {
    clearTimeout(blinkWait);
    blinkWait = undefined;
    isLowBlink = false;
  };
  handle.signal.addEventListener("abort", () => {
    clearTimeout(wait);
    stopBlink();
  });

  const change = (changes: Partial<Pick<Boopler, "name" | "color" | "thinkingColor">>) =>
    void act({ do: "change", id: handle.props.boopler.id, ...changes });

  function pick(one: Shown, color: Color) {
    change({ [one.of]: color });
    shown = one;
    clearTimeout(wait);
    wait = setTimeout(() => {
      shown = undefined;
      void handle.update();
    }, one.showsMs);
    void handle.update();
  }

  function open(isOpen: boolean) {
    isChanging = isOpen;
    isSure = false;
    isAtShortcuts = false;
    isPlacing = false;
    refusal = undefined;
    void handle.update();
  }
  const closes = on<HTMLFormElement, "submit">("submit", (event) => {
    event.preventDefault();
    open(false);
  });

  function place() {
    open(false);
    isPlacing = true;
  }
  /** Somebody gives him a picture of their own. It takes a moment until the program has made it smaller. */
  async function take(picture: File) {
    if (!isPlacing) open(true);
    isTaking = true;
    void handle.update();
    let answer = await givePicture(handle.props.boopler.id, picture);
    isTaking = false;
    if (answer.ok) return place();
    open(true);
    refusal = answer.why;
  }

  return () => {
    let { boopler, isOpen } = handle.props;
    let { state, text } = pageOf(handle);
    let { him } = text;
    let blinkCount = boopler.lowBatteryBlink ?? 0;
    let isBusy = boopler.light !== "off" || boopler.pressed !== undefined;
    if (isBusy || shown) {
      seenBlink = blinkCount;
      if (isLowBlink) stopBlink();
    } else if (blinkCount > seenBlink) {
      seenBlink = blinkCount;
      isLowBlink = true;
      handle.queueTask(() => {
        clearTimeout(blinkWait);
        let isReduced =
          typeof window !== "undefined" &&
          window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        blinkWait = setTimeout(
          () => {
            stopBlink();
            void handle.update();
          },
          lowBatteryBlinkMs(isReduced) + 40,
        );
      });
    }
    let dataLight = isBusy
      ? ringNow(boopler)
      : shown
        ? ringOf(shown.light)
        : isLowBlink
          ? "low-battery"
          : undefined;
    let called = nameOf(boopler, text);
    let primary = primaryStatus(boopler, text);
    let hint = hintOf(state, text);
    let isClosed = !isChanging && !isPlacing && !isAtShortcuts;

    return (
      <section
        data-light={dataLight}
        style={{
          "--light": boopler.color,
          "--thinking": boopler.thinkingColor,
          ...(dataLight === "counting"
            ? { "--part": masks[thirdsOf(boopler.pressed)], "--thirds": thirdsOf(boopler.pressed) }
            : {}),
        }}
        aria-label={called}
        mix={[
          view(isOpen),
          styles.room,
          takesDrops(),
          TakeEvent.on((event) => void take(event.picture)),
          PlaceEvent.on(place),
        ]}
      >
        <h1 mix={unseen}>{called}</h1>
        <Behind boopler={boopler} isPlacing={isPlacing} />
        <div mix={onWall.him}>
          <Light />
        </div>
        {hint && (
          <output data-covered={isClosed ? undefined : ""} mix={styles.hint}>
            {hint.says}
            <button type="button" mix={[button({ variant: "secondary" }), opens(hint.at)]}>
              {hint.look}
            </button>
          </output>
        )}
        <div
          data-open={isChanging || isAtShortcuts ? "" : undefined}
          data-own={boopler.picture?.isUsed ? "" : undefined}
          mix={styles.panel}
        >
          {isPlacing && (
            <form key="placing" mix={[styles.placing, closes]}>
              <Placing isTaking={isTaking} />
            </form>
          )}
          {isAtShortcuts && (
            <Shortcuts key="shortcuts" boopler={boopler} onClose={() => open(false)} />
          )}
          {isChanging && (
            <form key="change" mix={[styles.change, closes]}>
              <label mix={styles.field}>
                <span mix={styles.question}>{him.name}</span>
                <input
                  type="text"
                  autoComplete="off"
                  defaultValue={boopler.name}
                  maxLength={limits.name}
                  placeholder={text.rooms[boopler.room]}
                  mix={[
                    input(),
                    styles.nameInput,
                    ref((node: HTMLInputElement) => node.focus()),
                    on("change", (event) => change({ name: event.currentTarget.value })),
                  ]}
                />
              </label>
              <Where boopler={boopler} isTaking={isTaking} />
              {refusal && (
                <output>
                  <Wrong>{text.refusals[refusal]}</Wrong>
                </output>
              )}
              {/* Without keys, the button under the finger would turn into another one, and the browser would press that. */}
              {isSure ? (
                <Question
                  key="sure"
                  says={him.isSure}
                  keep={him.keep}
                  does={him.remove}
                  icon={<BinIcon />}
                  onKeep={(byKeyboard) => {
                    open(true);
                    if (byKeyboard) handle.queueTask(() => removal?.focus());
                  }}
                  onDo={() => void act({ do: "remove", id: boopler.id })}
                />
              ) : (
                <div key="end" mix={styles.end}>
                  <button
                    type="button"
                    mix={[
                      button({ variant: "secondary" }),
                      ref((node: HTMLButtonElement) => {
                        removal = node;
                      }),
                      on("click", () => {
                        isSure = true;
                        void handle.update();
                      }),
                    ]}
                  >
                    <BinIcon />
                    {him.remove}
                  </button>
                  <button type="submit" mix={button()}>
                    <CheckIcon />
                    {him.done}
                  </button>
                </div>
              )}
            </form>
          )}
          {isClosed && (
            <div key="who" mix={styles.who}>
              <div mix={styles.title}>
                <strong>{called}</strong>
                <span aria-live="polite" mix={styles.meta}>
                  {primary && <small mix={styles.status}>{primary}</small>}
                  {boopler.battery && <BatteryReadout battery={boopler.battery} text={him} />}
                </span>
              </div>
              <div mix={styles.acts}>
                <button
                  type="button"
                  title={him.change}
                  aria-label={`${called}, ${him.edit}`}
                  mix={[button({ variant: "secondary" }), on("click", () => open(true))]}
                >
                  <PencilIcon />
                  {him.edit}
                </button>
                <button
                  type="button"
                  mix={[
                    button({ variant: "secondary" }),
                    on("click", () => {
                      isAtShortcuts = true;
                      void handle.update();
                    }),
                  ]}
                >
                  <PressIcon />
                  {text.shortcuts.title}
                </button>
              </div>
            </div>
          )}
          {isClosed && (
            <div key="lights" mix={styles.lights}>
              {lights.map((one) => (
                <div
                  key={one.of}
                  aria-labelledby={`${handle.id}-${one.of}`}
                  mix={[
                    radioGroup(),
                    styles.colors,
                    on("change", (event) =>
                      pick(one, (event.target as HTMLInputElement).value as Color),
                    ),
                  ]}
                >
                  <span id={`${handle.id}-${one.of}`} mix={styles.when}>
                    {him[one.says]}
                  </span>
                  {Object.entries(one.all).map(([name, color]) => (
                    <label
                      key={name}
                      title={text.colors[name as keyof Texts["colors"]]}
                      mix={styles.color}
                    >
                      <input
                        type="radio"
                        name={`${one.of}-${boopler.id}`}
                        value={color}
                        aria-label={text.colors[name as keyof Texts["colors"]]}
                        checked={color === boopler[one.of]}
                        mix={choice.input}
                      />
                      <i
                        mix={[
                          mini({ color, isLit: color === boopler[one.of], size: "1.5em" }),
                          styles.dot,
                        ]}
                      />
                    </label>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    );
  };
}

/** Before there is any: an empty wall, and the way to the first one. */
export function EmptyRoom(handle: Handle<{ isOpen: boolean }>) {
  return () => {
    let { text } = pageOf(handle);
    return (
      <section mix={[view(handle.props.isOpen), styles.room]}>
        <span mix={[onWall.wall, inRoom("livingRoom")]} />
        <div mix={styles.nobody}>
          <h1 mix={styles.nobodyTitle}>{text.him.nobody}</h1>
          <p mix={styles.nobodyLine}>{text.him.nobodyLine}</p>
          <button type="button" mix={[button(), on("click", () => void act({ do: "add" }))]}>
            <PlusIcon />
            {text.add}
          </button>
        </div>
      </section>
    );
  };
}
