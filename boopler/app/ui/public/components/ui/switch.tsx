// RemixCN Switch: https://remixcn.com/
// Copyright (c) 2026 Jan Hesters. MIT License.
// Adapted from shadcn/ui (MIT, Copyright (c) 2023 shadcn) and Base UI (MIT, Copyright (c) 2019 Material-UI SAS).
// License texts: https://github.com/janhesters/remixcn/blob/main/THIRD_PARTY_NOTICES.md
import { attrs, css } from "remix/component";
import type { MixInput } from "remix/component";

import { readOnlyCheck } from "#remixcn/lib/read-only.tsx";
import { indicator, invalidState, mergeStyles, pressArea } from "#remixcn/lib/styles.ts";
import { uncheckedEntry } from "#remixcn/lib/unchecked-value.ts";

export type SwitchSize = "sm" | "default";

export interface SwitchControlOptions {
  /** The track's size: shadcn's default, or the smaller `sm`. */
  size?: SwitchSize;
  /**
   * Keeps the switch's state as it is: clicks, its label and Space change
   * nothing and fire no `change` event. It stays focusable and is announced
   * as read-only. Until the browser runs it, and outside a client entry, the
   * server renders the switch disabled, so nothing can change it before
   * then. A disabled switch submits nothing, so give the name to a hidden
   * input you render beside it, with the switch's value while it's on, and
   * leave the switch without a name. `disabled` wins when both are set.
   */
  readOnly?: boolean;
  /**
   * The value the form submits under the switch's name while it's off, as
   * Base UI's `uncheckedValue` does. A native switch submits nothing then, so
   * without it your action can't tell an off switch from a missing one. An
   * empty string is a value too. The switch's state when the form submits
   * decides, and the usual rules apply: a disabled or unnamed switch submits
   * nothing either way. It runs in the browser only.
   */
  uncheckedValue?: string;
}

// Ours: larger than shadcn's, and it grows with the text.
const sizes: Record<SwitchSize, string> = { default: "1em", sm: "0.85em" };

// The input is the track, and draws the thumb in its own ::after, at the
// inline end while it's on, mirrored in right-to-left text, while its ::before
// widens the area that takes a press. It stays a native
// checkbox with the switch role, so labels, Space, forms, reset and
// validation work without JavaScript. A read-only switch that the server
// renders disabled keeps the enabled look.
function trackRule(size: SwitchSize) {
  return css(
    mergeStyles(
      {
        appearance: "none",
        display: "inline-block",
        flexShrink: 0,
        verticalAlign: "middle",
        width: "3.1em",
        height: "1.8em",
        margin: 0,
        padding: 0,
        border: 0,
        borderRadius: "9999px",
        backgroundColor: "var(--input)",
        color: "light-dark(#fff, #8d8a84)",
        fontSize: sizes[size],
        cursor: "pointer",
        // His own green. While something is still on its way, or doesn't work, the element around it sets another color.
        "&:checked": { backgroundColor: "var(--switch-on, var(--listening))", color: "#fff" },
        '&:disabled:not([data-readonly]), &[aria-disabled="true"]': {
          cursor: "not-allowed",
          opacity: 0.5,
        },
      },
      pressArea,
      invalidState,
      { transition: "background-color 300ms ease" },
      indicator("thumb", { when: "&:checked", size: "1.36em" }),
      {
        // It moves with `translate`, which can stop between two pixels, so the way there is smooth.
        "&:checked::after": { insetInlineStart: "0.22em", translate: "1.3em" },
        "&:checked:dir(rtl)::after": { translate: "-1.3em" },
        "&::after": {
          insetInlineStart: "0.22em",
          boxShadow: "0 0.08em 0.25em rgb(0 0 0 / 0.3)",
          transition: "translate 320ms cubic-bezier(0.3, 1.3, 0.5, 1), background-color 300ms ease",
        },
      },
      // Forced colors drop the fill, so the track keeps a border, highlighted
      // once checked, and the thumb's position and outline show the state.
      {
        "@media (forced-colors: active)": {
          border: "1px solid",
          "&, &:focus-visible": { borderColor: "CanvasText" },
          "&:checked": { borderColor: "Highlight" },
        },
        // Ours: so a finger gets 44 pixels, see `pressArea`.
        "@media (pointer: coarse)": {
          "--press-block-start": "-11px",
          "--press-block-end": "-11px",
        },
      },
    ),
  );
}

const tracks: Record<SwitchSize, ReturnType<typeof css>> = {
  default: trackRule("default"),
  sm: trackRule("sm"),
};

/**
 * Draws the native checkbox you render as shadcn's switch, a track with its
 * thumb, and gives it the switch role, data-slot="switch" and data-size, such
 * as `<label><input type="checkbox" name="reminders" mix={switchControl()} /> Send reminders</label>`.
 * Its name, value, checked state, required, disabled, reset and validation
 * stay the browser's own, and so do its label and Space. The options set the
 * size, a read-only switch and the value it submits while off. Your own
 * attributes, events and mixins stay as they are.
 */
export function switchControl({
  size = "default",
  readOnly = false,
  uncheckedValue,
}: SwitchControlOptions = {}): MixInput<HTMLInputElement> {
  return [
    tracks[size],
    attrs({ role: "switch", "data-slot": "switch", "data-size": size }),
    uncheckedEntry(uncheckedValue),
    readOnlyCheck(readOnly),
  ];
}
