import { css, on, type Handle } from "remix/component";

import { batteryLabel, BatteryReadout, lowBatteryDot } from "../../app/actions/public/battery.tsx";
import { PlusIcon } from "../../app/actions/public/icons.tsx";
import { Light } from "../../app/actions/public/light.tsx";
import { inRoom, large, mini, onWall, tile, unseen, view } from "../../app/actions/public/looks.ts";
import type { Pictures } from "../../app/actions/public/picture-types.ts";
import { WithPictures } from "../../app/actions/public/shared.tsx";
import { isLowBattery, type Language } from "../../app/state.ts";
import type { PhoneTexts } from "../locales/en.ts";
import { texts } from "../locales/texts.ts";
import type { PhoneAction, PhoneBoopler, PhoneState } from "../state.ts";
import { CloseIcon, RefreshIcon } from "./icons.tsx";
import { corner, hanging, plate, says, top, wide } from "./looks.ts";
import { SettingUp } from "./setting-up.tsx";
import { phoneOf, PhonePage } from "./shared.tsx";

export interface AppProps {
  /** Calls back with everything whenever something has changed. */
  watch(watcher: (state: PhoneState) => void): PhoneState;
  act(action: PhoneAction): void;
  paste(): Promise<string | undefined>;
  open(address: string): void;
  language: Language;
  pictures: Pictures;
}

/** Human-readable age of a cached Bluetooth battery reading. */
export function batteryAge(
  batteryAt: string | undefined,
  now: number,
  text: PhoneTexts["him"]["age"],
): { readonly label: string; readonly isJustNow: boolean } {
  let at = batteryAt ? Date.parse(batteryAt) : Number.NaN;
  if (!Number.isFinite(at)) return { label: text.unknown, isJustNow: false };
  let minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return { label: text.justNow, isJustNow: true };
  if (minutes < 60) return { label: text.minutes(minutes), isJustNow: false };
  let hours = Math.floor(minutes / 60);
  if (hours < 24) return { label: text.hours(hours), isJustNow: false };
  return { label: text.days(Math.floor(hours / 24)), isJustNow: false };
}

function batteryStatusLine(
  boopler: PhoneBoopler,
  isUnreachable: boolean,
  now: number,
  text: PhoneTexts["him"],
): string | undefined {
  if (!boopler.battery) return isUnreachable ? text.batteryUnreachable() : undefined;
  let age = batteryAge(boopler.batteryAt, now, text.age);
  if (isUnreachable) return text.batteryUnreachable(age.label);
  return age.isJustNow ? text.batteryJustNow : text.batteryChecked(age.label);
}

const styles = {
  app: css({
    position: "relative",
    height: "100%",
    overflow: "clip",
    background: "var(--background)",
    // It's an app, so nobody selects its words or zooms into it by accident.
    WebkitTouchCallout: "none",
    WebkitUserSelect: "none",
    userSelect: "none",
    touchAction: "manipulation",
    "& :is(input, select)": { WebkitUserSelect: "auto", userSelect: "auto" },
  }),
  home: css(hanging),
  called: css({
    display: "grid",
    justifyItems: "start",
    gap: "0.28em",
    width: "100%",
    padding: "0.5em 0.75em 0.6em",
    "& > strong": { fontSize: "1.9em", ...large, lineHeight: 1.15 },
    "& > small": { color: "var(--secondary-foreground)", fontSize: "1em" },
  }),
  batteryRow: css({
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "0.35em 0.65em",
    width: "100%",
  }),
  batteryUnknown: css({
    fontSize: "0.95em",
    color: "var(--muted-foreground)",
  }),
  batteryAge: css({
    color: "var(--muted-foreground)",
    fontSize: "0.86em",
    lineHeight: 1.25,
  }),
  refresh: css({
    display: "inline-flex",
    flex: "none",
    alignItems: "center",
    gap: "0.35em",
    padding: "0.26em 0.72em 0.28em 0.58em",
    borderRadius: "2em",
    background: "var(--accent)",
    color: "var(--secondary-foreground)",
    fontSize: "0.86em",
    boxShadow: "var(--shadow-xs)",
    transition: "color 160ms ease",
    "&:hover": { color: "var(--foreground)" },
    "& > svg": { width: "0.95em", height: "0.95em", flex: "none" },
  }),
  others: css({ display: "flex", gap: "0.4em", marginRight: "auto" }),
  other: css({
    display: "block",
    borderRadius: "0.85em",
    transition: "opacity 200ms ease",
    "&:not([aria-current])": { opacity: 0.55 },
  }),
  wall: tile(),
};

/** One Boopler on the wall of his room. He works without the phone, so battery readings are cached until refreshed over Bluetooth. */
function Home(
  handle: Handle<{
    boopler: PhoneBoopler;
    isOpen: boolean;
    isUnreachable: boolean;
    isAwake: boolean;
    now: number;
  }>,
) {
  return () => {
    let { boopler, isAwake, isOpen, isUnreachable, now } = handle.props;
    let { act, text } = phoneOf(handle);
    let name = text.rooms[boopler.room];
    let ageLine = batteryStatusLine(boopler, isUnreachable, now, text.him);
    return (
      <section
        style={{ "--light": boopler.color }}
        aria-label={name}
        mix={[view(isOpen), styles.home]}
      >
        <span mix={[onWall.wall, inRoom(boopler.room)]} />
        <div mix={onWall.him}>
          <Light />
        </div>
        <div mix={plate}>
          <div mix={styles.called}>
            <strong>{name}</strong>
            <div mix={styles.batteryRow}>
              {boopler.battery ? (
                <BatteryReadout battery={boopler.battery} text={text.him} />
              ) : (
                <span mix={styles.batteryUnknown}>{text.him.batteryUnknown}</span>
              )}
              <button
                type="button"
                aria-label={`${text.him.checkBattery}, ${name}`}
                mix={[styles.refresh, on("click", () => act({ do: "check", id: boopler.id }))]}
              >
                <RefreshIcon />
                <span>{boopler.battery ? text.him.refreshBattery : text.him.checkBattery}</span>
              </button>
            </div>
            {ageLine && <span mix={styles.batteryAge}>{ageLine}</span>}
            {isAwake && <span mix={styles.batteryAge}>{text.him.setupStillOpen}</span>}
            <small>{text.him.ready}</small>
          </div>
        </div>
      </section>
    );
  };
}

/** The whole app. It shows what its program says, and does nothing by itself. */
export function App(handle: Handle<AppProps>) {
  let now = Date.now();
  let state = handle.props.watch((next) => {
    // Whoever has just come is the one that people want to see. It can also be one that was here before.
    let isNew = ({ id }: PhoneBoopler) => state.booplers.every((one) => one.id !== id);
    open = next.booplers.find(isNew)?.id ?? open;
    now = Date.now();
    state = next;
    void handle.update();
  });
  let open = state.booplers[0]?.id;

  // Keep cached battery age and setup-window hints fresh while the app stays open.
  let tick = setInterval(() => {
    if (!state.booplers.some((one) => one.battery) && !state.awakeUntil) return;
    now = Date.now();
    void handle.update();
  }, 30_000);
  let onVisible = () => {
    if (document.visibilityState !== "visible") return;
    now = Date.now();
    void handle.update();
  };
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisible);
  handle.signal.addEventListener("abort", () => {
    clearInterval(tick);
    if (typeof document !== "undefined")
      document.removeEventListener("visibilitychange", onVisible);
  });

  return () => {
    let { act, language, open: openPage, paste, pictures } = handle.props;
    let { awakeUntil = {}, booplers, step, unreachable = [] } = state;
    let text = texts[language];

    return (
      <PhonePage state={state} text={text} act={act} paste={paste} open={openPage}>
        <WithPictures pictures={pictures}>
          <main mix={styles.app}>
            {booplers.map((boopler) => {
              let until = awakeUntil[boopler.id];
              let isAwake = until !== undefined && Date.parse(until) > now;
              return (
                <Home
                  key={boopler.id}
                  boopler={boopler}
                  isOpen={!step && boopler.id === open}
                  isUnreachable={unreachable.includes(boopler.id)}
                  isAwake={isAwake}
                  now={now}
                />
              );
            })}
            {booplers.length === 0 && (
              <section key="empty" mix={[view(!step), styles.home]}>
                <span mix={[onWall.wall, inRoom("livingRoom")]} />
                <div mix={says.block}>
                  <h1 mix={says.title}>{text.empty.title}</h1>
                  <p mix={says.line}>{text.empty.line}</p>
                </div>
                <button type="button" mix={[wide.primary, on("click", () => act({ do: "add" }))]}>
                  {text.add}
                </button>
              </section>
            )}
            {step && <SettingUp key="setting-up" step={step} />}
            <nav mix={top}>
              {!step && booplers.length > 1 && (
                <div key="others" mix={styles.others}>
                  {booplers.map((one) => {
                    let isLow = isLowBattery(one.battery);
                    let status = one.battery ? batteryLabel(one.battery, text.him) : "";
                    return (
                      <button
                        key={one.id}
                        type="button"
                        aria-current={one.id === open ? "page" : undefined}
                        mix={[
                          styles.other,
                          on("click", () => {
                            open = one.id;
                            void handle.update();
                          }),
                        ]}
                      >
                        <span mix={[styles.wall, inRoom(one.room, "small")]}>
                          <i mix={mini({ color: one.color, size: "1.2em", isDarkWhenOff: true })} />
                          {isLow && <span aria-hidden="true" mix={lowBatteryDot} />}
                        </span>
                        <span mix={unseen}>
                          {status ? `${text.rooms[one.room]}, ${status}` : text.rooms[one.room]}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
              {step ? (
                <button
                  key="stop"
                  type="button"
                  aria-label={text.stop}
                  mix={[corner, on("click", () => act({ do: "stop" }))]}
                >
                  <CloseIcon />
                </button>
              ) : (
                booplers.length > 0 && (
                  <button
                    key="add"
                    type="button"
                    aria-label={text.add}
                    mix={[corner, on("click", () => act({ do: "add" }))]}
                  >
                    <PlusIcon />
                  </button>
                )
              )}
            </nav>
          </main>
        </WithPictures>
      </PhonePage>
    );
  };
}
