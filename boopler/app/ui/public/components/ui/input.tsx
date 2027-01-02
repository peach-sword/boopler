// RemixCN Input: https://remixcn.com/
// Copyright (c) 2026 Jan Hesters. MIT License.
// Adapted from shadcn/ui (MIT, Copyright (c) 2023 shadcn).
// License texts: https://github.com/janhesters/remixcn/blob/main/THIRD_PARTY_NOTICES.md
import { attrs, css } from "remix/component";
import type { MixInput } from "remix/component";

import { ariaStateStrings } from "#remixcn/lib/aria.ts";
import {
  buttonGroupItem,
  disabledField,
  fieldItem,
  invalidState,
  mergeStyles,
  transition,
  type Styles,
} from "#remixcn/lib/styles.ts";

/**
 * The native types input() suits. Checkboxes, radios, ranges and buttons
 * have their own entries, and a hidden input needs no styles.
 */
export type InputType =
  | "text"
  | "email"
  | "password"
  | "number"
  | "search"
  | "tel"
  | "url"
  | "date"
  | "datetime-local"
  | "month"
  | "time"
  | "week"
  | "file"
  | "color";

const space = (steps: number) => `calc(var(--spacing) * ${steps})`;

/**
 * Ours, also for Textarea: a soft surface with a thin line around it, and the text as large as everywhere. A finger gets 44 pixels, and with
 * smaller letters, an iPhone would zoom in.
 */
export const softField: Styles = {
  padding: "0.55em 0.9em",
  border: 0,
  borderRadius: "0.85em",
  backgroundColor: "var(--soft-sm)",
  boxShadow: "inset 0 0 0 1px var(--soft-edge)",
  '&[aria-invalid="true"]': { boxShadow: "inset 0 0 0 1.5px var(--destructive)" },
  "&:focus-visible": { outlineOffset: "-1px" },
  // Weaker than what somebody has typed in, but one can still read it.
  "&::placeholder": {
    color: "color-mix(in oklab, var(--foreground) 62%, transparent)",
    opacity: 1,
  },
  "@media (forced-colors: active)": { border: "1px solid" },
  "@media (pointer: coarse)": { minHeight: "44px", fontSize: "max(16px, 1em)" },
};

// The control's colors read the theme, and light-dark() tints the dark scheme as shadcn's dark: classes do.
const inputRule = css(
  mergeStyles(
    {
      display: "block",
      width: "100%",
      minWidth: 0,
      margin: 0,
      // These two start at the top edge instead: a file's button and name, and a color's swatch.
      '&:where([type="file"])': { paddingBlockStart: space(1) },
      '&:where([type="color"])': { paddingBlock: space(1) },
      "&::file-selector-button": {
        display: "inline-flex",
        height: space(6),
        marginInlineEnd: space(1),
        // Firefox sets the button lower on the line, which would push the input past 2rem.
        marginBlockEnd: `calc(${space(1)} * -1)`,
        padding: 0,
        border: 0,
        backgroundColor: "transparent",
        color: "var(--foreground)",
        fontSize: "var(--text-sm)",
        fontWeight: 500,
      },
      "&:focus-visible": { borderColor: "var(--ring)" },
    },
    transition("color", "background-color", "box-shadow"),
    invalidState,
    disabledField,
    buttonGroupItem,
    fieldItem,
    softField,
  ),
);

/**
 * Gives the native `<input>` you render shadcn's input look and
 * data-slot="input", such as
 * `<input name="email" type="email" required mix={input()} />`. Every native
 * attribute stays yours: name, type, value or defaultValue, required,
 * readOnly, disabled, autocomplete, list, form and the rest. So the browser
 * validates, autofills, suggests, submits and resets it, also before any
 * script runs. A boolean aria-* state, such as aria-invalid={true}, is
 * written as "true" or "false".
 *
 * It returns the look's rule first, so a `css()` made for your element and
 * mixed in after it wins.
 */
export function input(): MixInput<HTMLElement> {
  return [inputRule, attrs({ "data-slot": "input" }), ariaStateStrings()];
}
