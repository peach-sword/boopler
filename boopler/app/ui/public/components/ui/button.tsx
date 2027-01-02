// RemixCN Button: https://remixcn.com/
// Copyright (c) 2026 Jan Hesters. MIT License.
// Adapted from shadcn/ui (MIT, Copyright (c) 2023 shadcn), Base UI (MIT, Copyright (c) 2019 Material-UI SAS) and Remix (MIT, Copyright (c) 2025 Shopify Inc.).
// License texts: https://github.com/janhesters/remixcn/blob/main/THIRD_PARTY_NOTICES.md
import { attrs, createElement, createMixin, css } from "remix/component";
import type { MixInput } from "remix/component";

import { disabledControl } from "#remixcn/lib/aria.ts";
import {
  buttonGroupItem,
  destructiveText,
  disabledState,
  invalidState,
  keptRadius,
  mergeStyles,
  moreContrast,
  transition,
} from "#remixcn/lib/styles.ts";
import type { Styles } from "#remixcn/lib/styles.ts";

export const buttonVariantNames = [
  "default",
  "outline",
  "secondary",
  "ghost",
  "destructive",
  "link",
] as const;
export const buttonSizes = [
  "default",
  "xs",
  "sm",
  "lg",
  "icon",
  "icon-xs",
  "icon-sm",
  "icon-lg",
] as const;

export type ButtonVariant = (typeof buttonVariantNames)[number];
export type ButtonSize = (typeof buttonSizes)[number];

const space = (steps: number) => `calc(var(--spacing) * ${steps})`;
const text = (size: "xs" | "sm"): Styles => ({
  fontSize: `var(--text-${size})`,
  lineHeight: `var(--text-${size}--line-height)`,
});
const enabled = ':not(:disabled, [aria-disabled="true"])';
/** The look under a pointer that can hover, so a tap leaves none behind. */
const hovered = (styles: Styles): Styles => ({
  "@media (hover: hover)": { [`&:hover${enabled}`]: styles },
});
// Remix writes what's in `@media` last, so this has to weigh more than the look above.
const pressed = (styles: Styles): Styles => ({ [`&&:active${enabled}`]: styles });
const expanded = '&[aria-expanded="true"]';
const inGroup = ':where([data-slot="button-group"]) > &';
const iconSize = (size: string): Styles => ({
  '& :where(svg:not([data-slot="spinner"]))': { width: size, height: size },
});
// Tightens the padding beside an icon marked data-icon="inline-start" or "inline-end".
const iconPadding = (steps: number): Styles => ({
  '&:where(:has([data-icon="inline-start"]))': { paddingInlineStart: space(steps) },
  '&:where(:has([data-icon="inline-end"]))': { paddingInlineEnd: space(steps) },
});

// Ours: round, and in the size of the text around it. It gives way a little.
const base: Styles = mergeStyles(
  {
    display: "inline-flex",
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    maxWidth: "100%",
    margin: 0,
    padding: "0.35em 1.15em",
    border: 0,
    borderRadius: "2em",
    backgroundColor: "transparent",
    backgroundClip: "padding-box",
    color: "inherit",
    fontWeight: 500,
    lineHeight: 1.2,
    textAlign: "center",
    textDecoration: "none",
    whiteSpace: "nowrap",
    userSelect: "none",
    "& :where(svg)": { flexShrink: 0, pointerEvents: "none", width: "1.25em", height: "1.25em" },
    ...pressed({ translate: "0 1px" }),
    "&:focus-visible": { borderColor: "var(--ring)" },
    // An aria-disabled button keeps focus but is dimmed to half opacity, which
    // dims its ring too. The text color keeps that ring at 3:1 or more.
    '&[aria-disabled="true"]:focus-visible': { outlineColor: "var(--foreground)" },
    // Forced colors grays out a natively disabled button, but not an aria-disabled one.
    "@media (forced-colors: active)": {
      border: "1px solid",
      '&[aria-disabled="true"]': { color: "GrayText", borderColor: "GrayText" },
    },
  },
  transition("color", "background-color", "opacity", "translate"),
);

// Ours: one can see through it, so it fits on everything that it can lie on.
const red = (percent: number) => `color-mix(in oklab, var(--destructive) ${percent}%, transparent)`;

// Colors that differ by scheme use light-dark(), so a data-theme ancestor picks them too.
const variants: Record<ButtonVariant, Styles> = {
  default: {
    backgroundColor: "var(--primary)",
    color: "var(--primary-foreground)",
    ...hovered({
      backgroundColor: "color-mix(in oklab, var(--primary) 82%, var(--background))",
    }),
    ...pressed({ opacity: 0.8 }),
    '&:where(:disabled, [aria-disabled="true"])': { cursor: "default" },
  },
  outline: {
    borderColor: "light-dark(var(--border), var(--input))",
    backgroundColor:
      "light-dark(var(--background), color-mix(in oklab, var(--input) 30%, transparent))",
    ...hovered({
      backgroundColor:
        "light-dark(var(--muted), color-mix(in oklab, var(--input) 50%, transparent))",
      color: "var(--foreground)",
    }),
    // As in shadcn, an open button's fill changes only in light. With more contrast it changes in dark too.
    [expanded]: {
      backgroundColor:
        "light-dark(var(--muted), color-mix(in oklab, var(--input) 30%, transparent))",
      color: "var(--foreground)",
      ...moreContrast({ backgroundColor: "var(--muted)" }),
    },
    // As in shadcn, the dark border stays, and only the ring around it shows focus.
    "&:focus-visible": { borderColor: "light-dark(var(--ring), var(--input))" },
  },
  // Ours: a soft surface, as everything that one can press beside the main thing.
  secondary: {
    backgroundColor: "var(--secondary)",
    color: "var(--foreground)",
    ...hovered({ backgroundColor: "var(--soft-lg)" }),
    ...pressed({ backgroundColor: "var(--soft-xl)" }),
  },
  ghost: {
    color: "var(--secondary-foreground)",
    ...hovered({ backgroundColor: "var(--soft-md)", color: "var(--foreground)" }),
    ...pressed({ backgroundColor: "var(--soft-lg)" }),
    [expanded]: { backgroundColor: "var(--soft-md)", color: "var(--foreground)" },
  },
  destructive: {
    backgroundColor: red(13),
    ...destructiveText,
    ...hovered({ backgroundColor: red(21) }),
    ...pressed({ backgroundColor: red(28) }),
    "&:focus-visible": {
      borderColor: "color-mix(in oklab, var(--destructive) 40%, transparent)",
      outlineColor: "var(--destructive)",
    },
  },
  link: {
    color: "var(--primary)",
    textUnderlineOffset: "4px",
    ...hovered({ textDecoration: "underline" }),
  },
};

const sizes: Record<ButtonSize, Styles> = {
  // Ours: as high as a mouse or a finger needs it.
  default: {
    minHeight: "2.55em",
    gap: "0.5em",
    "& > svg": { marginInlineStart: "-0.2em" },
    "@media (pointer: coarse)": { minHeight: "max(44px, 2.55em)" },
  },
  xs: mergeStyles(
    {
      ...text("xs"),
      minHeight: space(6),
      gap: space(1),
      paddingBlock: space(0.5),
      paddingInline: space(2),
      borderRadius: keptRadius("md", "min(var(--radius-md), 10px)", "min(var(--radius-md), 8px)"),
      [inGroup]: { borderRadius: keptRadius("md", "var(--radius-lg)") },
    },
    iconPadding(1.5),
    iconSize("0.75rem"),
  ),
  sm: mergeStyles(
    {
      fontSize: "0.8rem",
      lineHeight: "inherit",
      minHeight: space(7),
      gap: space(1),
      paddingBlock: "1px",
      paddingInline: space(2.5),
      borderRadius: keptRadius("md", "min(var(--radius-md), 12px)", "min(var(--radius-md), 10px)"),
      [inGroup]: { borderRadius: keptRadius("md", "var(--radius-lg)") },
    },
    iconPadding(1.5),
    iconSize("0.875rem"),
  ),
  lg: mergeStyles(
    { minHeight: space(9), gap: space(1.5), paddingInline: space(2.5) },
    iconPadding(2),
  ),
  // Ours: a circle, as high as the other buttons.
  icon: {
    width: "2.55em",
    height: "2.55em",
    padding: 0,
    "@media (pointer: coarse)": { width: "44px", height: "44px" },
  },
  "icon-xs": mergeStyles(
    {
      width: space(6),
      height: space(6),
      paddingInline: 0,
      borderRadius: keptRadius("md", "min(var(--radius-md), 10px)", "min(var(--radius-md), 8px)"),
      [inGroup]: { borderRadius: keptRadius("md", "var(--radius-lg)") },
    },
    iconSize("0.75rem"),
  ),
  "icon-sm": {
    width: space(7),
    height: space(7),
    paddingInline: 0,
    borderRadius: keptRadius("md", "min(var(--radius-md), 12px)", "min(var(--radius-md), 10px)"),
    [inGroup]: { borderRadius: keptRadius("md", "var(--radius-lg)") },
  },
  "icon-lg": { width: space(9), height: space(9), paddingInline: 0 },
};

// One css() rule per variant and size, so states and sizes merge inside it
// and the group's joins outrank the base corners by specificity, not by order.
const rules = new Map<string, ReturnType<typeof css>>();

function buttonRule(variant: ButtonVariant, size: ButtonSize) {
  let key = `${variant} ${size}`;
  let rule = rules.get(key);
  if (!rule) {
    rule = css(
      mergeStyles(
        disabledState,
        base,
        variants[variant],
        sizes[size],
        invalidState,
        buttonGroupItem,
      ),
    );
    rules.set(key, rule);
  }
  return rule;
}

export interface ButtonOptions {
  /** The look: a filled primary action by default. */
  variant?: ButtonVariant;
  /** The height and padding. The icon sizes make a square for an icon without text. */
  size?: ButtonSize;
  /** Keeps a disabled button focusable once it runs in the browser, with aria-disabled="true" instead, for a loading state. */
  focusableWhenDisabled?: boolean;
}

const buttonBehavior = createMixin<
  HTMLElement,
  [options: Required<Pick<ButtonOptions, "variant" | "size">>]
>((handle, type) => {
  // Only a native button submits by default, so only it gets type="button".
  let defaults = type === "button" ? { type: "button" } : null;

  return ({ variant, size }) =>
    createElement(handle.element, {
      mix: attrs({
        ...defaults,
        "data-slot": "button",
        "data-variant": variant,
        "data-size": size,
      }),
    });
});

/**
 * Gives the element you render shadcn's button look, with its variant and
 * size, and data-slot, data-variant and data-size attributes. On a native
 * `<button>`, it defaults to type="button", so it only submits or resets a
 * form when you say so. On a link, `<a href="/invoices" mix={button()}>`,
 * it keeps the link's role and navigation. Your own attributes, events and
 * mixins stay as they are.
 *
 * A disabled button stays natively disabled, also in the server's HTML. With
 * `focusableWhenDisabled`, it keeps focus once it runs in the browser, inside
 * your client entry: it then renders aria-disabled="true" instead of disabled
 * and cancels its presses. A button you mark aria-disabled="true" yourself
 * keeps focus the same way.
 *
 * Its options are `variant`, `size` and `focusableWhenDisabled`. It returns
 * the look's rule first, as a style helper does, so a `css()` made for your
 * element and mixed in after it wins, and its press guard before your own
 * mixins, so a disabled press never reaches your capturing handlers. A rule
 * that first rendered elsewhere, before Button's, still loses: write it in
 * `@layer app` or set a token instead.
 */
export function button({
  variant = "default",
  size = "default",
  focusableWhenDisabled,
}: ButtonOptions = {}): MixInput<HTMLElement> {
  return [
    buttonRule(variant, size),
    disabledControl({ focusableWhenDisabled }),
    buttonBehavior({ variant, size }),
  ];
}
