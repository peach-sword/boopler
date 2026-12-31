import { css, Fragment, on, type Handle } from "remix/component";

import { button } from "#remixcn/ui/button.tsx";
import type { Texts } from "../../locales/en.ts";
import type { Said } from "../../state.ts";
import { serviceName } from "./links.tsx";
import { act } from "./live.ts";
import { arrives, heading, mini, sheet, view } from "./looks.ts";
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
    alignItems: "baseline",
    gap: "0.9em",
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
    gridTemplateColumns: "4em 2.6em 1fr auto",
    alignItems: "start",
    padding: "0.95em 0",
    borderTop: "1px solid var(--border)",
    ...arrives,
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
  }),
  done: css({
    display: "block",
    marginTop: "0.15em",
    color: "var(--muted-foreground)",
    fontSize: "0.7em",
    fontWeight: 400,
    letterSpacing: "-0.015em",
  }),
  used: css({
    display: "block",
    margin: "0.4em 0 0 1.5em",
    color: "var(--muted-foreground)",
    fontSize: "1em",
  }),
};

/** Everything somebody asked, and what he did, day by day. */
export function SaidList(handle: Handle<{ isOpen: boolean }>) {
  let isSure = false;

  function ask(next: boolean) {
    isSure = next;
    void handle.update();
  }

  return () => {
    let { state, text } = pageOf(handle);
    let { booplers, said } = state;
    let days = Map.groupBy(said, ({ at }) => dayName(at, text));

    return (
      <section aria-label={text.menu.said} mix={[view(handle.props.isOpen), sheet]}>
        <header mix={styles.header}>
          <h1 mix={heading}>{text.menu.said}</h1>
          {said.length > 0 && (
            <p mix={styles.forget}>
              {isSure ? (
                <Fragment>
                  {text.said.isSure}
                  <button
                    type="button"
                    mix={[button({ variant: "link" }), on("click", () => ask(false))]}
                  >
                    {text.said.keep}
                  </button>
                  <button
                    type="button"
                    mix={[
                      button(),
                      on("click", () => {
                        ask(false);
                        void act({ do: "forget-said" });
                      }),
                    ]}
                  >
                    {text.said.forget}
                  </button>
                </Fragment>
              ) : (
                <Fragment>
                  {text.said.here}
                  <button
                    type="button"
                    mix={[button({ variant: "link" }), on("click", () => ask(true))]}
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
                    <small mix={styles.used}>{usedOf(entry, text)}</small>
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
