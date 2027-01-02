import { css, on, ref, type Handle, type MixInput } from "remix/component";

import { mergeStyles } from "#remixcn/lib/styles.ts";
import { button } from "#remixcn/ui/button.tsx";
import { field } from "#remixcn/ui/field.tsx";
import { radio, radioGroup } from "#remixcn/ui/radio-group.tsx";
import { textarea } from "#remixcn/ui/textarea.tsx";
import { texts } from "../../locales/texts.ts";
import {
  howCareful,
  languages,
  limits,
  offAfterSteps,
  quieterSteps,
  type HowCareful,
  type Language,
  type Settings as SettingsState,
} from "../../state.ts";
import { CheckIcon, MoreIcon } from "./icons.tsx";
import { act } from "./live.ts";
import { heading, narrow, rows, rowStyles, sheet, unfolds, view, wholeRow } from "./looks.ts";
import { Question } from "./question.tsx";
import { pageOf } from "./shared.tsx";
import { Words } from "./words.tsx";

const looks = ["computer", "light", "dark"] as const;

const styles = {
  one: css({ display: "block", width: "auto", maxWidth: "44em", marginTop: "2.2em" }),
  levels: css({ marginTop: "0.2em" }),
  level: css(
    mergeStyles(rowStyles, wholeRow, {
      alignItems: "flex-start",
      minHeight: 0,
      padding: "0.95em 0",
      "& > input": { marginTop: "0.05em" },
      [narrow]: { minHeight: 0, padding: "0.9em 0" },
    }),
  ),
  levelName: css({
    marginRight: "auto",
    fontSize: "1.05em",
    fontWeight: 500,
    letterSpacing: "-0.02em",
  }),
  levelLine: css({
    display: "block",
    marginTop: "0.2em",
    color: "var(--muted-foreground)",
    fontSize: "0.95em",
    fontWeight: 400,
    letterSpacing: "-0.015em",
    lineHeight: 1.4,
    textWrap: "pretty",
  }),
  /** Below the level that it's about. */
  sure: css({ padding: "0 0 1.1em 2.25em", [narrow]: { paddingLeft: 0 } }),
  end: css({
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: "1em",
    marginTop: "0.6em",
    color: "var(--muted-foreground)",
  }),
  nerds: css(
    mergeStyles(unfolds, {
      maxWidth: "44em",
      marginTop: "1.6em",
      paddingTop: "1.1em",
      color: "var(--muted-foreground)",
    }),
  ),
  facts: css({
    display: "grid",
    gridTemplateColumns: "max-content minmax(0, 1fr)",
    gap: "0.5em 1.6em",
    marginTop: "1em",
    "& > dd": { color: "var(--foreground)", overflowWrap: "anywhere" },
  }),
  ours: css({ whiteSpace: "pre-line" }),
};

const set = (settings: Partial<SettingsState>) => void act({ do: "set", settings });

/** Makes a fieldset one question with a few answers. */
const asks = (): MixInput<HTMLElement> => [field.set(), radioGroup(), styles.one];

/** How he behaves, what he should know, and how the page looks. It counts for all Booplers. */
export function Settings(handle: Handle<{ language: Language; isOpen: boolean }>) {
  let isSaved = false;
  /** Somebody has written something new. */
  let isChanged = false;
  /** Waiting for the second click before he switches to "Without asking". */
  let isAsking = false;
  let carefulGroup: HTMLFieldSetElement | undefined;

  function focusCareful(level: HowCareful) {
    let radioNode = carefulGroup?.querySelector<HTMLInputElement>(
      `input[name="how-careful"][value="${level}"]`,
    );
    radioNode?.focus({ preventScroll: true });
  }

  function chooseCareful(level: HowCareful) {
    let now = pageOf(handle).state.settings.howCareful;
    if (level === "without-asking" && now !== "without-asking") {
      isAsking = true;
      void handle.update();
      return;
    }
    if (isAsking) {
      isAsking = false;
      void handle.update();
    }
    if (level !== now) void act({ do: "set", settings: { howCareful: level } });
  }

  function allowWithoutAsking(byKeyboard: boolean) {
    isAsking = false;
    void handle.update();
    void act({ do: "set", settings: { howCareful: "without-asking" } });
    if (byKeyboard) handle.queueTask(() => focusCareful("without-asking"));
  }

  function cancelWithoutAsking(byKeyboard = false) {
    if (!isAsking) return;
    let now = pageOf(handle).state.settings.howCareful;
    isAsking = false;
    void handle.update();
    if (byKeyboard) handle.queueTask(() => focusCareful(now));
  }

  return () => {
    let { isOpen, language } = handle.props;
    let { state, text } = pageOf(handle);
    let { about, settings } = state;
    let words = text.settings;
    if (!isOpen || settings.howCareful === "without-asking") isAsking = false;

    return (
      <section aria-label={text.menu.settings} mix={[view(isOpen), sheet]}>
        <h1 mix={heading}>{text.menu.settings}</h1>
        <fieldset
          aria-describedby={`${handle.id}-careful`}
          mix={[
            field.set(),
            radioGroup({ value: settings.howCareful }),
            styles.one,
            ref((node: HTMLFieldSetElement) => {
              carefulGroup = node;
            }),
            on<HTMLElement, "change">("change", (event) => {
              let target = event.target as HTMLInputElement;
              if (target.name === "how-careful") chooseCareful(target.value as HowCareful);
            }),
            on<HTMLElement, "click">("click", (event) => {
              let target = event.target as HTMLInputElement;
              if (
                isAsking &&
                target.type === "radio" &&
                target.name === "how-careful" &&
                target.value !== "without-asking"
              ) {
                cancelWithoutAsking();
              }
            }),
            on<HTMLElement, "keydown">("keydown", (event) => {
              if (isAsking && event.key === "Escape") {
                event.preventDefault();
                cancelWithoutAsking(true);
              }
            }),
          ]}
        >
          <legend mix={field.legend()}>{words.careful}</legend>
          <ul mix={[rows.list, styles.levels]}>
            {howCareful.map((level) => {
              let { line, name } = words.carefulLevels[level];
              return (
                <li key={level} mix={rows.item}>
                  <label mix={styles.level}>
                    <input
                      type="radio"
                      name="how-careful"
                      value={level}
                      checked={level === settings.howCareful}
                      mix={radio()}
                    />
                    <b mix={styles.levelName}>
                      {name}
                      <small mix={styles.levelLine}>{line}</small>
                    </b>
                  </label>
                  {level === "without-asking" && isAsking && (
                    <div mix={styles.sure}>
                      <Question
                        keep={words.carefulNo}
                        does={words.carefulYes}
                        isHarmless
                        atStart
                        onKeep={cancelWithoutAsking}
                        onDo={allowWithoutAsking}
                      />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          <p id={`${handle.id}-careful`} mix={field.description()}>
            {words.carefulLine}
          </p>
        </fieldset>
        <fieldset aria-describedby={`${handle.id}-off`} mix={asks()}>
          <legend mix={field.legend()}>{words.off}</legend>
          <Words
            name="off"
            now={String(settings.offAfterSeconds)}
            all={offAfterSteps.map((value) => [String(value), words.offSteps[value]])}
            onPick={(value) =>
              set({ offAfterSeconds: Number(value) as SettingsState["offAfterSeconds"] })
            }
          />
          <p id={`${handle.id}-off`} mix={field.description()}>
            {words.offLine}
          </p>
        </fieldset>
        <fieldset mix={asks()}>
          <legend mix={field.legend()}>{words.quieter}</legend>
          <Words
            name="quieter"
            now={String(settings.quieterDb)}
            all={quieterSteps.map((value) => [String(value), words.quieterSteps[value]])}
            onPick={(value) => set({ quieterDb: Number(value) as SettingsState["quieterDb"] })}
          />
        </fieldset>
        <form
          mix={[
            styles.one,
            on("submit", async (event, signal) => {
              event.preventDefault();
              let instructions = String(new FormData(event.currentTarget).get("instructions"));
              let answer = await act({ do: "set", settings: { instructions } });
              isSaved = answer.ok;
              isChanged = !answer.ok;
              if (!signal.aborted) void handle.update();
            }),
          ]}
        >
          <field.Context id="instructions">
            <label mix={field.label()}>{words.instructions}</label>
            <p mix={field.description()}>{words.instructionsLine}</p>
            <textarea
              name="instructions"
              rows={4}
              maxLength={limits.instructions}
              defaultValue={settings.instructions}
              mix={[
                textarea(),
                field.control(),
                on("input", (event) => {
                  let isOther = event.currentTarget.value !== settings.instructions;
                  if (!isSaved && isOther === isChanged) return;
                  isSaved = false;
                  isChanged = isOther;
                  void handle.update();
                }),
              ]}
            />
          </field.Context>
          <p mix={styles.end}>
            <output>{isSaved && words.saved}</output>
            <button type="submit" disabled={!isChanged} mix={button()}>
              <CheckIcon />
              {words.save}
            </button>
          </p>
        </form>
        <fieldset mix={asks()}>
          <legend mix={field.legend()}>{words.language}</legend>
          <Words
            name="language"
            now={language}
            all={languages.map((value) => [value, texts[value].language])}
            onPick={(value) => set({ language: value as Language })}
          />
        </fieldset>
        <fieldset mix={asks()}>
          <legend mix={field.legend()}>{words.look}</legend>
          <Words
            name="look"
            now={settings.theme ?? "computer"}
            all={looks.map((value) => [value, words.looks[value]])}
            onPick={(value) =>
              set({ theme: value === "computer" ? null : (value as SettingsState["theme"]) })
            }
          />
        </fieldset>
        <details mix={styles.nerds}>
          <summary>
            {words.nerds}
            <MoreIcon />
          </summary>
          <dl mix={styles.facts}>
            <dt>{words.version}</dt>
            <dd>{about.version}</dd>
            <dt>{words.address}</dt>
            <dd>{about.address}</dd>
            <dt>{words.folder}</dt>
            <dd>{about.folder}</dd>
            <dt>{words.ours}</dt>
            <dd mix={styles.ours}>{about.instructions}</dd>
          </dl>
        </details>
      </section>
    );
  };
}
