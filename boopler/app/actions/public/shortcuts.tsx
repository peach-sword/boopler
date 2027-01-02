import { css, Fragment, on, ref, type Handle } from "remix/component";

import { moreContrast, type Styles } from "#remixcn/lib/styles.ts";
import { button } from "#remixcn/ui/button.tsx";
import { input } from "#remixcn/ui/input.tsx";
import { radio, radioGroup } from "#remixcn/ui/radio-group.tsx";
import { textarea } from "#remixcn/ui/textarea.tsx";
import type { Texts } from "../../locales/en.ts";
import {
  limits,
  presses,
  type Answer,
  type Boopler,
  type Choice,
  type Press,
  type PressThing,
  type PressTo,
  type Shortcut,
} from "../../state.ts";
import { BinIcon, CheckIcon, FindIcon, PencilIcon, PlayIcon, PlusIcon } from "./icons.tsx";
import { act } from "./live.ts";
import { byFinger, inset, large, narrow, opens, option, rows, slim, surface } from "./looks.ts";
import { pageOf } from "./shared.tsx";
import { Waiting, Wrong } from "./signs.tsx";
import { Words } from "./words.tsx";

/** With more than that, people type a part of the name. */
const manyChoices = 10;
/** So many of them fit into a row. */
const namedThings = 3;

/** On a phone, two or three buttons only fit beside each other without their icons. */
const onlyWords: Styles = {
  "& svg": { display: "none" },
  "& > button": { paddingInline: "0.8em" },
};

const styles = {
  all: css({ display: "grid", gap: "0.9em", width: "100%", padding: "0.5em 0.6em 0.3em" }),
  title: css({ fontSize: "1.9em", ...large, lineHeight: 1.15 }),
  once: css({ marginTop: "0.35em", color: "var(--secondary-foreground)" }),
  list: css({ marginTop: "0.2em" }),
  one: css({
    ...surface,
    display: "grid",
    gridTemplateColumns: "8em minmax(0, 1fr) auto",
    alignItems: "center",
    gap: "0 1em",
    minHeight: "3.9em",
    padding: `0.6em ${inset}`,
    [narrow]: { gridTemplateColumns: "minmax(0, 1fr) auto" },
  }),
  press: css({ fontWeight: 500 }),
  does: css({
    overflowWrap: "anywhere",
    textWrap: "pretty",
    color: "var(--secondary-foreground)",
    "&[data-set]": { color: "var(--foreground)" },
    [narrow]: { gridRow: 2, gridColumn: 1 },
  }),
  /** A prompt can be long. */
  prompt: css({
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    overflow: "hidden",
  }),
  buttons: css({
    display: "flex",
    alignItems: "center",
    gap: "0.5em",
    [narrow]: { gridRow: "1 / 3", gridColumn: 2 },
    [slim]: {
      gridRow: 3,
      gridColumn: "1 / -1",
      flexWrap: "wrap",
      marginTop: "0.6em",
      ...onlyWords,
    },
  }),
  result: css({ minHeight: "1.3em", color: "var(--secondary-foreground)" }),
  end: css({
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: "0.6em",
    [slim]: {
      ...onlyWords,
      gap: "0.4em",
      // Three of them are as wide as the row.
      "& > button:not(:only-of-type)": { flex: "1 1 auto", paddingInline: "0.5em" },
    },
  }),
  first: css({ marginRight: "auto" }),

  /** Beside each other, so there's room for what belongs to the one that counts. */
  whats: css({
    marginTop: "0.2em",
    gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
    [narrow]: { gridTemplateColumns: "minmax(0, 1fr)" },
  }),

  search: css({
    position: "relative",
    "& > svg": {
      position: "absolute",
      top: "calc(50% - 0.65em)",
      left: "0.8em",
      width: "1.3em",
      height: "1.3em",
      color: "var(--muted-foreground)",
      pointerEvents: "none",
    },
  }),
  searchField: css({ paddingLeft: "2.7em" }),
  /** It scrolls by itself, so the buttons below it stay where they are. */
  things: css({
    display: "grid",
    gap: "0.15em",
    gridAutoRows: "max-content",
    maxHeight: "min(19em, 34vh)",
    margin: "0 -0.4em",
    padding: "0 0.4em",
    overflow: "hidden auto",
    scrollbarWidth: "thin",
  }),
  room: css({ marginTop: "0.5em", color: "var(--muted-foreground)", fontSize: "0.9em" }),
  thing: css({
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "0.2em 1em",
    minHeight: "2.7em",
  }),
  name: css({
    display: "flex",
    alignItems: "center",
    gap: "0.7em",
    minHeight: "2.4em",
    cursor: "pointer",
    [byFinger]: { minHeight: "44px" },
  }),
  check: css({
    appearance: "none",
    position: "relative",
    flex: "none",
    width: "1.4em",
    height: "1.4em",
    margin: 0,
    borderRadius: "0.45em",
    backgroundColor: "var(--soft-sm)",
    boxShadow: "inset 0 0 0 1px color-mix(in oklab, var(--foreground) 34%, transparent)",
    cursor: "inherit",
    transition: "background-color 140ms ease, box-shadow 140ms ease",
    ...moreContrast({ boxShadow: "inset 0 0 0 1px var(--soft-edge)" }),
    "&:checked": { backgroundColor: "var(--foreground)", boxShadow: "none" },
    "&:checked::after": {
      content: '""',
      position: "absolute",
      top: "0.26em",
      left: "0.5em",
      width: "0.32em",
      height: "0.62em",
      borderRight: "2px solid var(--background)",
      borderBottom: "2px solid var(--background)",
      rotate: "42deg",
    },
    "@media (forced-colors: active)": { appearance: "auto" },
  }),
  field: css({ display: "grid", gap: "0.4em" }),
  /** It grows with its text, and then scrolls by itself. */
  says: css({
    fieldSizing: "content",
    minHeight: "6.2em",
    maxHeight: "min(14em, 34vh)",
    scrollbarWidth: "thin",
  }),
  label: css({ color: "var(--secondary-foreground)", fontSize: "0.95em" }),
};

const isUpAndDown = ({ kind }: Pick<Choice, "kind">) => kind === "blinds";

/** What a press does, in a few words, such as "Ceiling lamp off, Blind down". */
export function saysShortcut(shortcut: Shortcut, { quote, shortcuts: words }: Texts) {
  if (shortcut.do === "ask") return quote(shortcut.says);
  if (shortcut.do === "add") return words.adds(quote(shortcut.item), shortcut.list.name);
  let { things } = shortcut;
  let named = things
    .slice(0, things.length > namedThings ? namedThings - 1 : undefined)
    .map((one) => {
      if (one.kind === "scene") return one.name;
      return `${one.name} ${words[isUpAndDown(one) ? "blinds" : "does"][one.to]}`;
    });
  let more = things.length - named.length;
  return named.join(", ") + (more > 0 ? ` ${words.more(more)}` : "");
}

/** What didn't work, in one sentence for the first of them. */
function saysProblem(answer: Answer, { refusals, shortcuts: words }: Texts) {
  if (answer.ok) return words.done;
  let [problem] = answer.problems ?? [];
  return problem ? words.problems[problem.why](problem.name) : refusals[answer.why];
}

/** What people put on two presses, three, and a long one. One press isn't a question. */
export function Shortcuts(handle: Handle<{ boopler: Boopler; onClose: () => void }>) {
  let changing: Press | undefined;
  /** What came of trying one out. */
  let tried: { press: Press; says: string; isGoing?: boolean } | undefined;

  async function tryIt(press: Press) {
    tried = { press, says: pageOf(handle).text.him.connecting, isGoing: true };
    void handle.update();
    let answer = await act({ do: "try-shortcut", id: handle.props.boopler.id, press });
    if (handle.signal.aborted) return;
    tried = { press, says: saysProblem(answer, pageOf(handle).text) };
    void handle.update();
  }
  function change(press: Press | undefined) {
    changing = press;
    tried = undefined;
    void handle.update();
  }

  return () => {
    let { boopler, onClose } = handle.props;
    let { text } = pageOf(handle);
    let words = text.shortcuts;
    if (changing)
      return (
        <Change
          key={changing}
          boopler={boopler}
          press={changing}
          onClose={() => change(undefined)}
        />
      );
    return (
      <div mix={styles.all}>
        <div>
          <h2
            tabIndex={-1}
            mix={[styles.title, ref((node: HTMLHeadingElement) => node.focus())]}
            style={{ outline: "none" }}
          >
            {words.title}
          </h2>
          <p mix={styles.once}>{words.once}</p>
        </div>
        <ul mix={[rows.list, styles.list]}>
          {presses.map((press) => {
            let its = boopler.shortcuts[press];
            let isGoing = tried?.press === press && tried.isGoing === true;
            return (
              <li key={press} mix={styles.one}>
                <span mix={styles.press}>{words.presses[press]}</span>
                <span
                  data-set={its ? "" : undefined}
                  mix={[styles.does, its?.do === "ask" && styles.prompt]}
                >
                  {its ? saysShortcut(its, text) : words.nothing}
                </span>
                <span mix={styles.buttons}>
                  {its && its.do !== "ask" && (
                    <button
                      type="button"
                      aria-label={`${words.tryIt}: ${words.presses[press]}`}
                      disabled={isGoing}
                      mix={[
                        button({ variant: "secondary", focusableWhenDisabled: true }),
                        on("click", () => void tryIt(press)),
                      ]}
                    >
                      {isGoing ? <Waiting /> : <PlayIcon />}
                      {words.tryIt}
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={`${its ? words.change : words.choose}: ${words.presses[press]}`}
                    mix={[button({ variant: "secondary" }), on("click", () => change(press))]}
                  >
                    {its ? <PencilIcon /> : <PlusIcon />}
                    {its ? words.change : words.choose}
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
        <div mix={styles.end}>
          <output mix={[styles.result, styles.first]}>
            {tried
              ? `${words.presses[tried.press]}: ${tried.says}`
              : Object.values(boopler.shortcuts).some((one) => one.do === "ask") && words.tryAsk}
          </output>
          <button type="button" mix={[button(), on("click", onClose)]}>
            <CheckIcon />
            {text.him.done}
          </button>
        </div>
      </div>
    );
  };
}

type What = Shortcut["do"];
const whats = ["home", "add", "ask"] as const satisfies readonly What[];

/** What one of them does. Nothing counts before somebody saves it. */
function Change(handle: Handle<{ boopler: Boopler; press: Press; onClose: () => void }>) {
  let { boopler, press } = handle.props;
  let before = boopler.shortcuts[press];
  let what: What = before?.do ?? "home";
  let things: readonly PressThing[] = before?.do === "home" ? before.things : [];
  let list = before?.do === "add" ? before.list : undefined;
  let item = before?.do === "add" ? before.item : "";
  let says = before?.do === "ask" ? before.says : "";
  /** Their rooms come first, and they stay there while somebody clicks. */
  const picked = new Set(things.map(({ id }) => id));
  const wasPicked = ({ id }: Choice) => picked.has(id);
  let wanted = "";
  let choices: readonly Choice[] | undefined;
  let problem: string | undefined;
  const focused = ref((node: HTMLElement) => node.focus());

  handle.queueTask(async () => {
    let answer = await act({ do: "find-choices", id: boopler.id });
    if (handle.signal.aborted) return;
    choices = (answer.ok && answer.choices) || [];
    list ??= choices.find(({ kind }) => kind === "list");
    void handle.update();
  });

  const show = (change: () => void) => {
    change();
    problem = undefined;
    void handle.update();
  };

  async function pick(one: Choice, isPicked: boolean) {
    // The next one most likely goes the same way, such as all lamps off.
    let last = things.findLast(
      ({ kind }) => kind !== "scene" && isUpAndDown({ kind }) === isUpAndDown(one),
    );
    let to: PressTo = one.kind === "scene" ? "on" : (last?.to ?? "off");
    show(() => {
      things = things.filter(({ id }) => id !== one.id);
      if (isPicked) things = [...things, { ...one, to }];
    });
    if (!isPicked || one.kind !== "scene") return;
    let answer = await act({ do: "look-into", id: boopler.id, choice: one.id });
    if (handle.signal.aborted) return;
    if (!answer.ok) {
      things = things.filter(({ id }) => id !== one.id);
      problem = pageOf(handle).text.refusals[answer.why];
    }
    void handle.update();
  }

  const turn = (id: string, to: PressTo) =>
    show(() => {
      things = things.map((one) => (one.id === id ? { ...one, to } : one));
    });

  function now(): Shortcut | undefined {
    if (what === "ask") return says.trim() ? { do: "ask", says } : undefined;
    if (what === "add")
      return list && item.trim()
        ? { do: "add", list: { id: list.id, name: list.name }, item }
        : undefined;
    return things.length > 0 ? { do: "home", things: [...things] } : undefined;
  }
  async function save(shortcut: Shortcut | null) {
    let answer = await act({ do: "set-shortcut", id: boopler.id, press, shortcut });
    if (answer.ok) return handle.props.onClose();
    show(() => undefined);
    problem = pageOf(handle).text.refusals[answer.why];
    void handle.update();
  }

  function thing(one: Choice) {
    let words = pageOf(handle).text.shortcuts;
    let its = things.find(({ id }) => id === one.id);
    return (
      <div key={one.id} mix={styles.thing}>
        <label mix={styles.name}>
          <input
            type="checkbox"
            checked={its !== undefined}
            mix={[
              styles.check,
              on("change", (event) => void pick(one, event.currentTarget.checked)),
            ]}
          />
          <span>{one.name}</span>
        </label>
        {its && one.kind !== "scene" && (
          <Words
            name={`${handle.id}-${one.id}`}
            label={one.name}
            now={its.to}
            all={(["on", "off", "over"] as const).map((to) => [
              to,
              words[isUpAndDown(one) ? "blindsTo" : "to"][to],
            ])}
            isSmall
            onPick={(to) => turn(one.id, to as PressTo)}
          />
        )}
      </div>
    );
  }

  function atHome(all: readonly Choice[]) {
    let words = pageOf(handle).text.shortcuts;
    let its = all.filter(({ kind }) => kind !== "list");
    // What's on it already is always there, also if it's gone at home.
    let gone = things.filter(({ id }) => its.every((one) => one.id !== id));
    if (its.length + gone.length === 0) return nothingFor(words.noHome);
    let isIn = ({ id, name, room = "" }: Choice) =>
      `${name} ${room}`.toLowerCase().includes(wanted.trim().toLowerCase()) ||
      things.some((one) => one.id === id);
    let scenes = its.filter(({ kind }) => kind === "scene");
    let rooms = Map.groupBy(
      [...gone, ...its.filter(({ kind }) => kind !== "scene")].filter(isIn),
      ({ room = "" }) => room,
    );
    return (
      <Fragment>
        {its.length > manyChoices && (
          <div mix={styles.search}>
            <FindIcon />
            <input
              type="search"
              aria-label={words.search}
              placeholder={words.search}
              mix={[
                input(),
                styles.searchField,
                on("input", (event) => {
                  wanted = event.currentTarget.value;
                  void handle.update();
                }),
              ]}
            />
          </div>
        )}
        <fieldset aria-label={words.whats.home.name} mix={styles.things}>
          {[...rooms]
            .toSorted(
              ([a, those], [b, others]) =>
                Number(others.some(wasPicked)) - Number(those.some(wasPicked)) ||
                a.localeCompare(b),
            )
            .map(([room, those]) => (
              <Fragment key={`room-${room}`}>
                <small mix={styles.room}>{room || words.noRoom}</small>
                {those.map(thing)}
              </Fragment>
            ))}
          {scenes.some(isIn) && (
            <Fragment key="scenes">
              <small mix={styles.room}>{words.scenes}</small>
              {scenes.filter(isIn).map(thing)}
            </Fragment>
          )}
        </fieldset>
      </Fragment>
    );
  }

  const nothingFor = (why: string) => (
    <p>
      {why}{" "}
      <button type="button" mix={[button({ variant: "secondary" }), opens("connections")]}>
        {pageOf(handle).text.menu.connections}
      </button>
    </p>
  );

  function onList(all: readonly Choice[]) {
    let words = pageOf(handle).text.shortcuts;
    let lists = all.filter(({ kind }) => kind === "list");
    if (lists.length === 0) return nothingFor(words.noList);
    return (
      <Fragment>
        <label mix={styles.field}>
          <span mix={styles.label}>{words.item}</span>
          <input
            type="text"
            autoComplete="off"
            defaultValue={item}
            maxLength={limits.item}
            placeholder={words.itemSuch}
            mix={[input(), on("input", (event) => show(() => (item = event.currentTarget.value)))]}
          />
        </label>
        {lists.length > 1 && (
          <Words
            name={`${handle.id}-list`}
            label={words.which}
            now={list?.id ?? ""}
            all={lists.map((one) => [one.id, one.name])}
            isSmall
            onPick={(value) => show(() => (list = lists.find(({ id }) => id === value)))}
          />
        )}
      </Fragment>
    );
  }

  return () => {
    let { text } = pageOf(handle);
    let words = text.shortcuts;
    let its = now();
    return (
      <form
        mix={[
          styles.all,
          on("submit", (event) => {
            event.preventDefault();
            let shortcut = now();
            if (shortcut) void save(shortcut);
          }),
          on<HTMLElement, "keydown">("keydown", (event) => {
            if (event.key === "Escape") handle.props.onClose();
          }),
        ]}
      >
        <h2 mix={styles.title}>{words.presses[press]}</h2>
        <ul
          aria-label={words.what}
          mix={[
            radioGroup(),
            rows.list,
            styles.whats,
            on("change", (event) =>
              show(() => (what = (event.target as HTMLInputElement).value as What)),
            ),
          ]}
        >
          {whats.map((one) => (
            <li key={one} role="presentation" mix={rows.item}>
              <label mix={option.row}>
                <input
                  type="radio"
                  name={`${handle.id}-what`}
                  value={one}
                  checked={one === what}
                  mix={[radio(), ...(one === what ? [focused] : [])]}
                />
                <b mix={option.name}>
                  {words.whats[one].name}
                  <small mix={option.line}>{words.whats[one].line}</small>
                </b>
              </label>
            </li>
          ))}
        </ul>
        {what === "ask" ? (
          <label key="ask" mix={styles.field}>
            <span mix={styles.label}>{words.says}</span>
            <textarea
              rows={3}
              autoComplete="off"
              defaultValue={says}
              maxLength={limits.says}
              placeholder={words.saysSuch}
              mix={[
                textarea(),
                styles.says,
                on("input", (event) => show(() => (says = event.currentTarget.value))),
              ]}
            />
          </label>
        ) : choices ? (
          what === "home" ? (
            atHome(choices)
          ) : (
            onList(choices)
          )
        ) : (
          <p key="looking">
            <Waiting /> {text.him.connecting}
          </p>
        )}
        <output mix={styles.result}>{problem && <Wrong>{problem}</Wrong>}</output>
        <div mix={styles.end}>
          {before && (
            <button
              type="button"
              mix={[
                button({ variant: "secondary" }),
                styles.first,
                on("click", () => void save(null)),
              ]}
            >
              <BinIcon />
              {words.clear}
            </button>
          )}
          <button
            type="button"
            mix={[button({ variant: "secondary" }), on("click", () => handle.props.onClose())]}
          >
            {words.stop}
          </button>
          <button type="submit" disabled={!its} mix={button()}>
            <CheckIcon />
            {text.settings.save}
          </button>
        </div>
      </form>
    );
  };
}
