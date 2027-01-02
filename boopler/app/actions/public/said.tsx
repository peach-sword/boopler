import { css, Fragment, on, ref, type Handle } from "remix/component";

import { button } from "#remixcn/ui/button.tsx";
import type { Texts } from "../../locales/en.ts";
import type { Said } from "../../state.ts";
import { BinIcon } from "./icons.tsx";
import { serviceName } from "./links.tsx";
import { act } from "./live.ts";
import {
  arrives,
  byFinger,
  heading,
  inset,
  tag,
  mini,
  narrow,
  sheet,
  surface,
  view,
} from "./looks.ts";
import { Question } from "./question.tsx";
import { pageOf } from "./shared.tsx";
import { nameOf } from "./side.tsx";

/** The tools of the program by what they are for people. */
const usedFor: [keyof Texts["said"]["used"], RegExp][] = [
  ["web", /^web_/],
  ["weather", /weather/],
  ["clock", /clock/],
  ["calendar", /^calendar_/],
  ["reminders", /^reminders_/],
  ["notes", /note/],
  ["files", /^file_/],
  ["computer", /^(desktop|clipboard|shell)_/],
];

/** Such as "Calendar", each one only once, and only if it worked. */
function usedOf({ used }: Said, text: Texts) {
  let names = used.flatMap(({ connection, isDone, service, tool }) => {
    if (isDone && connection) return [service ? serviceName(service, text) : connection];
    let found = isDone && usedFor.find(([, tools]) => tools.test(tool));
    return found ? [text.said.used[found[0]]] : [];
  });
  return [...new Set(names)].join(", ");
}

const dayOf = (date: Date) => date.toDateString();

function dayName(at: string, { htmlLang, said }: Texts) {
  let date = new Date(at);
  let yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  if (dayOf(date) === dayOf(new Date())) return said.today;
  if (dayOf(date) === dayOf(yesterday)) return said.yesterday;
  return date.toLocaleDateString(htmlLang, { weekday: "long", day: "numeric", month: "long" });
}

const styles = {
  /** The sentence belongs to the heading, and the button stands apart from both. */
  header: css({
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "0.9em 2em",
  }),
  here: css({ marginTop: "0.5em", color: "var(--muted-foreground)" }),
  nothing: css({ marginTop: "1.6em", color: "var(--muted-foreground)", fontSize: "1.15em" }),
  day: css({
    margin: "1.9em 0 0.5em",
    color: "var(--muted-foreground)",
    fontSize: "1em",
    fontWeight: 400,
  }),
  entries: css({ display: "grid", gap: "0.5em" }),
  entry: css({
    ...surface,
    ...arrives,
    display: "grid",
    gridTemplateColumns: "4em 2.6em minmax(0, 1fr) auto",
    alignItems: "start",
    padding: `0.95em ${inset}`,
    [narrow]: { gridTemplateColumns: "3.6em 2em minmax(0, 1fr)", rowGap: "0.5em" },
  }),
  time: css({
    paddingTop: "0.3em",
    color: "var(--muted-foreground)",
    fontVariantNumeric: "tabular-nums",
  }),
  who: css({ marginTop: "0.4em" }),
  asked: css({
    maxWidth: "36em",
    fontSize: "1.5em",
    fontWeight: 300,
    letterSpacing: "-0.03em",
    textWrap: "pretty",
    overflowWrap: "break-word",
    [narrow]: { gridColumn: "1 / -1", gridRow: 2 },
  }),
  done: css({
    display: "block",
    marginTop: "0.15em",
    color: "var(--muted-foreground)",
    fontSize: "0.7em",
    fontWeight: 400,
    letterSpacing: "-0.015em",
  }),
  /** What he did it with, and the way to forget it. */
  meta: css({
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: "0.5em",
    margin: "-0.1em 0 0 1.2em",
    "& > button": { margin: "-0.2em -0.3em -0.2em 0" },
    [narrow]: { gridColumn: 3, gridRow: 1, margin: 0 },
    [byFinger]: { "& > button": { margin: "-0.5em -0.5em -0.5em 0" } },
  }),
  sure: css({ gridColumn: "3 / -1", marginTop: "0.7em", [narrow]: { gridColumn: "1 / -1" } }),
};

const focusNow = (node: Element | null | undefined) => {
  if (node instanceof HTMLElement) node.focus({ preventScroll: true });
};

/** Everything somebody asked, and what he did, day by day. */
export function SaidList(handle: Handle<{ isOpen: boolean }>) {
  let isSure = false;
  let forgetting: string | undefined;
  let section: HTMLElement | undefined;
  let headingNode: HTMLHeadingElement | undefined;
  let pendingFocus: { gone: string; next?: string | undefined } | undefined;

  const focusEntry = (id?: string) => {
    let target =
      id === undefined
        ? undefined
        : [
            ...(section?.querySelectorAll<HTMLButtonElement>("button[data-forget-entry]") ?? []),
          ].find((node) => node.dataset.forgetEntry === id);
    focusNow(target ?? headingNode);
  };

  function askAll(next: boolean, byKeyboard = false) {
    isSure = next;
    if (next) forgetting = undefined;
    void handle.update();
    if (!next && byKeyboard)
      handle.queueTask(() =>
        focusNow(section?.querySelector<HTMLElement>("button[data-forget-all]")),
      );
  }

  function askOne(id: string | undefined, byKeyboard = false) {
    let before = forgetting;
    forgetting = id;
    if (id !== undefined) isSure = false;
    void handle.update();
    if (id === undefined && before && byKeyboard) handle.queueTask(() => focusEntry(before));
  }

  function confirmOne(id: string, byKeyboard: boolean) {
    if (byKeyboard) {
      let entries = pageOf(handle).state.said;
      let index = entries.findIndex((entry) => entry.id === id);
      pendingFocus = { gone: id, next: entries[index + 1]?.id ?? entries[index - 1]?.id };
    }
    forgetting = undefined;
    void handle.update();
    void act({ do: "forget-said", id });
  }

  function confirmAll(byKeyboard: boolean) {
    isSure = false;
    void handle.update();
    void act({ do: "forget-said" });
    if (byKeyboard) handle.queueTask(() => focusNow(headingNode));
  }

  return () => {
    let { state, text } = pageOf(handle);
    let { booplers, said } = state;
    if (!handle.props.isOpen) {
      isSure = false;
      forgetting = undefined;
      pendingFocus = undefined;
    }
    if (forgetting && !said.some((entry) => entry.id === forgetting)) forgetting = undefined;
    if (pendingFocus && !said.some((entry) => entry.id === pendingFocus!.gone)) {
      let target = pendingFocus.next;
      pendingFocus = undefined;
      handle.queueTask(() => focusEntry(target));
    }
    let days = Map.groupBy(said, ({ at }) => dayName(at, text));

    return (
      <section
        aria-label={text.menu.said}
        mix={[
          view(handle.props.isOpen),
          sheet,
          ref((node: HTMLElement) => {
            section = node;
          }),
          on("keydown", (event) => {
            if (event.key !== "Escape") return;
            if (forgetting) {
              event.preventDefault();
              askOne(undefined, true);
            } else if (isSure) {
              event.preventDefault();
              askAll(false, true);
            }
          }),
        ]}
      >
        <header mix={styles.header}>
          <div>
            <h1
              tabIndex={-1}
              mix={[
                heading,
                ref((node: HTMLHeadingElement) => {
                  headingNode = node;
                }),
              ]}
            >
              {text.menu.said}
            </h1>
            {said.length > 0 && <p mix={styles.here}>{text.said.here}</p>}
          </div>
          {said.length > 0 &&
            (isSure ? (
              <Question
                key="sure"
                says={text.said.isSure}
                keep={text.said.keep}
                does={text.said.forget}
                icon={<BinIcon />}
                onKeep={(byKeyboard) => askAll(false, byKeyboard)}
                onDo={confirmAll}
              />
            ) : (
              <button
                key="ask-all"
                type="button"
                data-forget-all=""
                mix={[button({ variant: "secondary" }), on("click", () => askAll(true))]}
              >
                <BinIcon />
                {text.said.forget}
              </button>
            ))}
        </header>
        {said.length === 0 && <p mix={styles.nothing}>{text.said.nothing}</p>}
        {[...days].map(([day, entries]) => (
          <Fragment key={day}>
            <h2 mix={styles.day}>{day}</h2>
            <ol mix={styles.entries}>
              {entries.map((entry) => {
                let { at, boopler: id, done, id: key, isRunning, said: asked } = entry;
                let boopler = booplers.find((one) => one.id === id);
                let used = usedOf(entry, text);
                let isAsking = forgetting === key;
                let label = `${text.said.forgetOne}: ${text.quote(asked)}`;
                return (
                  <li key={key} mix={styles.entry}>
                    <time dateTime={at} mix={styles.time}>
                      {new Date(at).toLocaleTimeString(text.htmlLang, {
                        hour: "numeric",
                        minute: "2-digit",
                        hour12: false,
                      })}
                    </time>
                    <span title={boopler && nameOf(boopler, text)}>
                      <i
                        mix={[
                          mini({
                            color: boopler?.color ?? "var(--muted-foreground)",
                            thinkingColor: boopler?.thinkingColor,
                            light: isRunning && boopler ? boopler.light : "off",
                            size: "1.05em",
                          }),
                          styles.who,
                        ]}
                      />
                    </span>
                    <p mix={styles.asked}>
                      {text.quote(asked)}
                      <small mix={styles.done}>
                        {done || (isRunning ? text.said.working : "")}
                      </small>
                    </p>
                    <div mix={styles.meta}>
                      {used && <small mix={tag}>{used}</small>}
                      <button
                        key={`ask-${key}`}
                        type="button"
                        data-forget-entry={key}
                        aria-label={label}
                        title={text.said.forgetOne}
                        style={isAsking ? { visibility: "hidden" } : undefined}
                        mix={[
                          button({ variant: "ghost", size: "icon" }),
                          on("click", () => askOne(key)),
                        ]}
                      >
                        <BinIcon />
                      </button>
                    </div>
                    {isAsking && (
                      <div key={`sure-${key}`} mix={styles.sure}>
                        <Question
                          says={text.said.isSureOne}
                          keep={text.said.keep}
                          does={text.said.forgetOne}
                          label={label}
                          icon={<BinIcon />}
                          atStart
                          onKeep={(byKeyboard) => askOne(undefined, byKeyboard)}
                          onDo={(byKeyboard) => confirmOne(key, byKeyboard)}
                        />
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
          </Fragment>
        ))}
      </section>
    );
  };
}
