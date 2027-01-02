import { css, on, ref, type Handle } from "remix/component";

import { button } from "#remixcn/ui/button.tsx";
import { input } from "#remixcn/ui/input.tsx";
import { MoreIcon } from "../../app/actions/public/icons.tsx";
import type { Step } from "../state.ts";
import { phoneOf } from "./shared.tsx";

const keyPage = "https://platform.openai.com/api-keys";

const styles = {
  form: css({ display: "grid", gap: "0.7em", width: "100%", padding: "0.35em" }),
  row: css({ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto", gap: "0.6em" }),
  field: css({ background: "light-dark(rgb(255 255 255 / 0.72), rgb(0 0 0 / 0.28))" }),
  /** The phone's own list opens for it. */
  networks: css({
    position: "relative",
    "& > svg": { position: "absolute", top: "0.75em", right: "0.8em", pointerEvents: "none" },
  }),
  list: css({ appearance: "none", color: "inherit", font: "inherit", textOverflow: "ellipsis" }),
  below: css({
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "1em",
    padding: "0 0.4em",
    color: "var(--secondary-foreground)",
    fontSize: "0.9em",
    textWrap: "balance",
  }),
};

/** Nobody wants a phone to correct a key or a password. */
const asTyped = {
  autoComplete: "off",
  autoCapitalize: "none",
  autoCorrect: "off",
  spellcheck: false,
} as const;

/** The key for his AI. People copy it at OpenAI, so one tap is enough. */
export function KeyForm(handle: Handle<{ step: Extract<Step, { is: "key" }> }>) {
  let typed = "";

  function use(key: string) {
    typed = key;
    phoneOf(handle).act({ do: "use-key", key });
  }
  async function paste(field: HTMLInputElement) {
    let copied = await phoneOf(handle).paste();
    if (copied) use(copied);
    else field.focus();
  }

  let before: Extract<Step, { is: "key" }>["problem"];

  return () => {
    let { isChecking, problem } = handle.props.step;
    // Whoever has copied the wrong thing copies the right one now, and wants to paste that.
    if (problem !== before && (problem === "shape" || problem === "refused")) typed = "";
    before = problem;
    let { open, text } = phoneOf(handle);
    let { key: words } = text;
    return (
      <form
        mix={[
          styles.form,
          on("submit", (event) => {
            event.preventDefault();
            let field = event.currentTarget.elements.namedItem("key") as HTMLInputElement;
            if (field.value) use(field.value);
            else void paste(field);
          }),
        ]}
      >
        <div mix={styles.row}>
          <input
            type="password"
            name="key"
            aria-label={words.label}
            placeholder="sk-…"
            value={typed}
            {...asTyped}
            mix={[
              input(),
              styles.field,
              on("input", (event) => {
                typed = event.currentTarget.value;
                void handle.update();
              }),
            ]}
          />
          <button type="submit" disabled={isChecking} mix={button()}>
            {isChecking ? text.moment : typed ? words.save : words.paste}
          </button>
        </div>
        <div mix={styles.below}>
          <span>{words.stays}</span>
          <button
            type="button"
            mix={[button({ variant: "secondary" }), on("click", () => open(keyPage))]}
          >
            {words.get}
          </button>
        </div>
      </form>
    );
  };
}

/** What somebody has typed. `isOther` means one that he doesn't see, such as a hidden one. */
export interface TypedWifi {
  name: string;
  password: string;
  isOther: boolean;
}
/** No Wi-Fi can have such a name. */
const other = "\n";

interface WifiFormProps {
  step: Extract<Step, { is: "wifi" }>;
  /** It lives as long as the whole setup. So it's still there if he falls asleep while somebody looks for the password. */
  typed: TypedWifi;
}

/** The Wi-Fi that he should use. He has looked himself, so the right one is mostly there already. */
export function WifiForm(handle: Handle<WifiFormProps>) {
  let nameField: HTMLInputElement | undefined;
  let passwordField: HTMLInputElement | undefined;
  let isTrying = true;

  function edit() {
    let isNameless = nameField?.isConnected && nameField.value === "";
    let field = isNameless ? nameField : passwordField;
    field?.focus();
    field?.select();
  }

  return () => {
    let { typed } = handle.props;
    let wasTrying = isTrying;
    isTrying = handle.props.step.joins !== undefined;
    // Somebody has just come here, or it didn't work.
    if (wasTrying && !isTrying) handle.queueTask(edit);
    let { known, networks } = handle.props.step;
    let { act, text } = phoneOf(handle);
    let { wifi: words } = text;
    let isOther = typed.isOther || networks.length === 0;
    let name = isOther
      ? typed.name
      : (networks.find((one) => one === typed.name) ?? networks[0] ?? "");
    return (
      <form
        mix={[
          styles.form,
          on("submit", (event) => {
            event.preventDefault();
            if (name) act({ do: "join", name, password: typed.password });
          }),
        ]}
      >
        <div mix={styles.networks}>
          <select
            aria-label={words.name}
            mix={[
              input(),
              styles.field,
              styles.list,
              on("change", (event) => {
                let { value } = event.currentTarget;
                typed.isOther = value === other;
                typed.name = typed.isOther ? "" : value;
                typed.password = "";
                handle.queueTask(edit);
                void handle.update();
              }),
            ]}
          >
            {networks.map((one) => (
              <option key={one} value={one} selected={!isOther && one === name}>
                {one}
              </option>
            ))}
            <option key="other" value={other} selected={isOther}>
              {words.other}
            </option>
          </select>
          <MoreIcon />
        </div>
        {isOther && (
          <input
            key="name"
            type="text"
            aria-label={words.name}
            placeholder={words.otherName}
            value={typed.name}
            {...asTyped}
            mix={[
              input(),
              styles.field,
              ref((node: HTMLInputElement) => {
                nameField = node;
              }),
              on("input", (event) => {
                typed.name = event.currentTarget.value;
                void handle.update();
              }),
            ]}
          />
        )}
        <div mix={styles.row}>
          {/* One can read it, because nobody types a long password blindly without a mistake. */}
          <input
            type="text"
            aria-label={words.password}
            placeholder={!isOther && name === known ? words.known : words.password}
            value={typed.password}
            {...asTyped}
            mix={[
              input(),
              styles.field,
              ref((node: HTMLInputElement) => {
                passwordField = node;
              }),
              on("input", (event) => {
                typed.password = event.currentTarget.value;
                void handle.update();
              }),
            ]}
          />
          <button type="submit" mix={button()}>
            {words.connect}
          </button>
        </div>
      </form>
    );
  };
}
