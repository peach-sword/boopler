import { css, on, ref, type Handle } from "remix/component";

import { radioGroup } from "#remixcn/ui/radio-group.tsx";
import { byFinger, choice, narrow } from "./looks.ts";

const styles = {
  words: css({
    display: "inline-flex",
    flexWrap: "wrap",
    gap: 0,
    justifySelf: "start",
    width: "auto",
    maxWidth: "100%",
    padding: "0.22em",
    borderRadius: "2.22em",
    backgroundColor: "var(--soft-md)",
  }),
  word: css({
    ...choice.around,
    display: "flex",
    alignItems: "center",
    minHeight: "2.25em",
    padding: "0.3em 1.05em",
    borderRadius: "2em",
    color: "var(--secondary-foreground)",
    transition: "background-color 140ms ease, color 140ms ease",
    "@media (hover: hover)": { "&:hover": { color: "var(--foreground)" } },
    "&:has(:checked)": {
      // In the dark, it has to be brighter than the surface around it, also on the glass in his room.
      backgroundColor: "light-dark(var(--accent), var(--soft-xl))",
      color: "var(--accent-foreground)",
      boxShadow: "var(--shadow-xs)",
    },
    "[data-small] > &": {
      minHeight: "2.05em",
      padding: "0.2em 0.85em",
      [narrow]: { padding: "0.2em 0.7em" },
    },
    [byFinger]: { "&, [data-small] > &": { minHeight: "44px" } },
  }),
};

export interface WordsProps {
  name: string;
  /** What people choose, if there's no fieldset around it that says so. */
  label?: string;
  /** The value of the one that counts. */
  now: string;
  all: readonly (readonly [value: string, says: string])[];
  /** In a row with other things. */
  isSmall?: boolean;
  /** It gets the focus when it comes. */
  hasFocus?: boolean;
  onPick(value: string): void;
}

/** A row of words of which one counts. */
export function Words(handle: Handle<WordsProps>) {
  const focused = ref((node: HTMLElement) => node.focus());
  return () => {
    let { all, hasFocus, isSmall, label, name, now, onPick } = handle.props;
    return (
      <div
        aria-label={label}
        data-small={isSmall ? "" : undefined}
        mix={[
          ...(label ? [radioGroup()] : []),
          styles.words,
          on("change", (event) => onPick((event.target as HTMLInputElement).value)),
        ]}
      >
        {all.map(([value, says]) => (
          <label key={value} mix={styles.word}>
            <input
              type="radio"
              name={name}
              value={value}
              checked={value === now}
              mix={[choice.input, ...(hasFocus && value === now ? [focused] : [])]}
            />
            <span>{says}</span>
          </label>
        ))}
      </div>
    );
  };
}
