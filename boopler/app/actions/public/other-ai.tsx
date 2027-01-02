import { css, Fragment, on, ref, type Handle } from "remix/component";

import { button } from "#remixcn/ui/button.tsx";
import { input } from "#remixcn/ui/input.tsx";
import type { Action, Answer } from "../../state.ts";
import { CheckIcon, NextIcon } from "./icons.tsx";
import { plate } from "./plate.tsx";
import { pageOf } from "./shared.tsx";

const styles = {
  form: css({ display: "grid", gap: "0.9em" }),
  field: css({ display: "grid", gap: "0.4em" }),
  send: css({ justifySelf: "end", marginTop: "0.2em" }),
};

export interface OtherChoiceProps {
  isBusy: boolean;
  run: (action: Action) => Promise<Answer>;
}

/** An address, a key, and then one of the models that are there. */
export function OtherChoice(handle: Handle<OtherChoiceProps>) {
  let models: string[] | undefined;

  async function send(form: HTMLFormElement) {
    let given = new FormData(form);
    let [address, key, model] = ["address", "key", "model"].map((name) =>
      String(given.get(name) ?? ""),
    ) as [string, string, string];
    if (models) return void handle.props.run({ do: "use-other", address, model });
    let answer = await handle.props.run({ do: "find-models", address, key });
    if (!answer.ok) return;
    models = answer.models ?? [];
    await handle.update();
    form.querySelector<HTMLInputElement>("[name=model]")?.focus({ preventScroll: true });
  }

  /** Somewhere else, there are other models. */
  function again() {
    if (!models) return;
    models = undefined;
    void handle.update();
  }

  return () => {
    let { state, text } = pageOf(handle);
    let words = text.runsOn.other;
    // Whoever only wants another model has given him the rest already.
    let { other } = state.runsOn;
    return (
      <form
        mix={[
          plate,
          styles.form,
          on("submit", (event) => {
            event.preventDefault();
            void send(event.currentTarget);
          }),
        ]}
      >
        <label mix={styles.field}>
          <span>{words.address}</span>
          <input
            // Not `url`, because browsers only take that with `https://` in front.
            inputMode="url"
            name="address"
            defaultValue={other?.address}
            placeholder="https://openrouter.ai/api/v1"
            autoComplete="off"
            required
            mix={[
              input(),
              on("input", again),
              ref((node: HTMLInputElement) => node.focus({ preventScroll: true })),
            ]}
          />
        </label>
        <label mix={styles.field}>
          <span>{words.key}</span>
          <input
            type="password"
            name="key"
            placeholder={other && words.isSaved}
            autoComplete="off"
            spellcheck={false}
            mix={[input(), on("input", again)]}
          />
        </label>
        {models && (
          <Fragment>
            <label mix={styles.field}>
              <span>{words.model}</span>
              <input
                name="model"
                list={`${handle.id}-models`}
                autoComplete="off"
                spellcheck={false}
                required
                mix={input()}
              />
            </label>
            <datalist id={`${handle.id}-models`}>
              {models.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </datalist>
          </Fragment>
        )}
        <button type="submit" disabled={handle.props.isBusy} mix={[button(), styles.send]}>
          {models ? <CheckIcon /> : <NextIcon />}
          {models ? words.use : words.next}
        </button>
      </form>
    );
  };
}
