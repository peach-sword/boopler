import { css, Fragment, on, ref, type Handle } from "remix/component";

import { button } from "#remixcn/ui/button.tsx";
import type { Texts } from "../../locales/en.ts";
import type { Said } from "../../state.ts";
import { serviceName } from "./links.tsx";
import { act } from "./live.ts";
import { arrives, heading, mini, narrow, sheet, view } from "./looks.ts";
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
  header: css({
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: "0.5em 2em",
  }),
  forget: css({
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    gap: "0.4em 0.9em",
    color: "var(--muted-foreground)",
  }),
  nothing: css({ marginTop: "1.6em", color: "var(--muted-foreground)", fontSize: "1.15em" }),
  day: css({
    margin: "1.9em 0 0.5em",
    color: "var(--muted-foreground)",
    fontSize: "1em",
    fontWeight: 400,
  }),
  entry: css({
    display: "grid",
    gridTemplateColumns: "4em 2.6em minmax(0, 1fr) auto",
    alignItems: "start",
    padding: "0.95em 0",
    borderTop: "1px solid var(--border)",
    ...arrives,
    "@media (hover: hover) and (pointer: fine)": {
      "--forget-opacity": 0,
      "&:hover, &:focus-within": { "--forget-opacity": 1 },
    },
    [narrow]: {
      gridTemplateColumns: "3.6em 2em minmax(0, 1fr)",
      rowGap: "0.5em",
    },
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
  meta: css({
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    justifyContent: "flex-end",
    gap: "0.2em 0.55em",
    margin: "0.4em 0 0 1.5em",
    color: "var(--muted-foreground)",
    fontSize: "1em",
    [narrow]: { gridColumn: 3, gridRow: 1, margin: "0.3em 0 0" },
  }),
  used: css({ fontSize: "1em" }),
  forgetOne: css({
    padding: "0.2em 0.45em 0.25em",
    margin: "-0.2em -0.45em -0.25em 0",
    opacity: "var(--forget-opacity, 1)",
    "@media (pointer: coarse)": { minHeight: "2.75em", margin: "-0.65em -0.45em -0.2em 0" },
  }),
  confirm: css({
    gridColumn: "3 / -1",
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    gap: "0.4em 0.9em",
    marginTop: "0.7em",
    color: "var(--muted-foreground)",
    ...arrives,
    [narrow]: {
      gridColumn: "1 / -1",
      gap: "0.4em 0.55em",
      "& > button[data-variant='default']": { paddingInline: "0.9em" },
      "& > button[data-variant='link']": { paddingInline: "0.2em" },
    },
  }),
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
          {said.length > 0 && (
            <p mix={styles.forget}>
              {isSure ? (
                <Fragment>
                  <span>{text.said.isSure}</span>
                  <button
                    key="keep-all"
                    type="button"
                    mix={[
                      button({ variant: "link" }),
                      ref(focusNow),
                      on("click", (event) => askAll(false, event.detail === 0)),
                    ]}
                  >
                    {text.said.keep}
                  </button>
                  <button
                    key="forget-all"
                    type="button"
                    mix={[button(), on("click", (event) => confirmAll(event.detail === 0))]}
                  >
                    {text.said.forget}
                  </button>
                </Fragment>
              ) : (
                <Fragment>
                  {text.said.here}
                  <button
                    key="ask-all"
                    type="button"
                    data-forget-all=""
                    mix={[button({ variant: "link" }), on("click", () => askAll(true))]}
                  >
                    {text.said.forget}
                  </button>
                </Fragment>
              )}
            </p>
          )}
        </header>
        {said.length === 0 && <p mix={styles.nothing}>{text.said.nothing}</p>}
        {[...days].map(([day, entries]) => (
          <Fragment key={day}>
            <h2 mix={styles.day}>{day}</h2>
            <ol>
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
                      {used && <small mix={styles.used}>{used}</small>}
                      <button
                        key={`ask-${key}`}
                        type="button"
                        data-forget-entry={key}
                        aria-label={label}
                        style={isAsking ? { visibility: "hidden" } : undefined}
                        mix={[
                          button({ variant: "link" }),
                          styles.forgetOne,
                          on("click", () => askOne(key)),
                        ]}
                      >
                        {text.said.forgetOne}
                      </button>
                    </div>
                    {isAsking && (
                      <p key={`sure-${key}`} mix={styles.confirm}>
                        <span>{text.said.isSureOne}</span>
                        <button
                          key={`keep-${key}`}
                          type="button"
                          mix={[
                            button({ variant: "link" }),
                            ref(focusNow),
                            on("click", (event) => askOne(undefined, event.detail === 0)),
                          ]}
                        >
                          {text.said.keep}
                        </button>
                        <button
                          key={`forget-${key}`}
                          type="button"
                          aria-label={label}
                          mix={[
                            button(),
                            on("click", (event) => confirmOne(key, event.detail === 0)),
                          ]}
                        >
                          {text.said.forgetOne}
                        </button>
                      </p>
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
