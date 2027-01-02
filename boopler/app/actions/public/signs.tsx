import { css, type Handle, type RemixNode } from "remix/component";

import { CircleAlertIcon } from "#remixcn/lib/icons.tsx";

const waiting = css({
  display: "inline-block",
  flex: "none",
  width: "1.15em",
  height: "1.15em",
  borderRadius: "50%",
  verticalAlign: "-0.22em",
  // His own ring while he connects: peach, and it turns. It stands still for people who want less movement.
  background: "conic-gradient(from 90deg, transparent 12%, var(--connecting))",
  maskImage: "radial-gradient(closest-side, transparent 68%, black 72%)",
  "@keyframes waiting": { to: { rotate: "360deg" } },
  "@media (prefers-reduced-motion: no-preference)": { animation: "waiting 900ms linear infinite" },
  "@media (forced-colors: active)": { background: "CanvasText" },
});

/** Something takes a moment. The words beside it say what. */
export const Waiting = () => () => <i aria-hidden="true" mix={waiting} />;

const wrong = css({
  display: "flex",
  gap: "0.45em",
  color: "var(--destructive)",
  textAlign: "start",
  textWrap: "pretty",
  "& > svg": { flex: "none", width: "1.25em", height: "1.25em" },
});

/** What went wrong, with a sign, because not everybody sees the color. */
export function Wrong(handle: Handle<{ children?: RemixNode }>) {
  return () => (
    <span mix={wrong}>
      <CircleAlertIcon />
      <span>{handle.props.children}</span>
    </span>
  );
}
