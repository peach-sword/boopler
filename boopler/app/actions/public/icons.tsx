import { Fragment, type Handle, type RemixNode } from "remix/component";

import { Icon } from "#remixcn/lib/icons.tsx";
import type { views } from "../../state.ts";

/** Our own icons, on RemixCN's grid of 24 by 24. */
const icon = (shape: RemixNode) => () => () => <Icon>{shape}</Icon>;

export const PlusIcon = icon(<path d="M12 5v14M5 12h14" />);
export const PencilIcon = icon(
  <path d="M4 20l1-4.2L16.2 4.6a2 2 0 0 1 2.8 0l.4.4a2 2 0 0 1 0 2.8L8.2 19 4 20zM14.5 6.5l3 3" />,
);
export const PictureIcon = icon(
  <path d="M5.5 4h13A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5v-13A1.5 1.5 0 0 1 5.5 4zM4 16l4.5-4.5 4 4M11.5 14.5l3-3L20 17M9 8.5h.01" />,
);
/** His button from the front, pressed. */
export const PressIcon = icon(
  <Fragment>
    <circle cx="12" cy="12" r="8.5" />
    <circle cx="12" cy="12" r="3.5" />
  </Fragment>,
);
export const PlayIcon = icon(<path d="M8 5.5v13l10.5-6.5z" fill="currentColor" />);
export const StopIcon = icon(
  <rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" />,
);
export const MoreIcon = icon(<path d="M7 10l5 5 5-5" />);

// What a button does. Each one stands beside a word.
export const BinIcon = icon(
  <path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4l.8-12M10.2 11v5.5M13.8 11v5.5" />,
);
export const CheckIcon = icon(<path d="M5 12.5l4.5 4.5L19 7.5" />);
export const PlugIcon = icon(
  <path d="M12 21v-4M9 8V3.5M15 8V3.5M17.5 8v4.5A4.5 4.5 0 0 1 13 17h-2a4.5 4.5 0 0 1-4.5-4.5V8z" />,
);
export const UnplugIcon = icon(
  <path d="M4 4l16 16M12 21v-4M9 5.5v-2M15 8V3.5M10.5 8h7v4.5c0 .9-.3 1.7-.7 2.4M13.8 17H11a4.5 4.5 0 0 1-4.5-4.5V8" />,
);
export const AgainIcon = icon(<path d="M19.5 12a7.5 7.5 0 1 1-2.4-5.5M19.5 3.5v4h-4" />);
export const GetIcon = icon(<path d="M12 4v11M7.5 11l4.5 4.5 4.5-4.5M5 20h14" />);
/** To another page, in the browser. */
export const OutIcon = icon(<path d="M8.5 15.5l8-8M10 7h7v7" />);
export const LeaveIcon = icon(
  <path d="M10.5 4.5H6A1.5 1.5 0 0 0 4.5 6v12A1.5 1.5 0 0 0 6 19.5h4.5M15 8l4 4-4 4M19 12H9.5" />,
);
/** One instead of another. */
export const SwapIcon = icon(
  <path d="M5 8.5h13M14.5 5l3.5 3.5L14.5 12M19 15.5H6M9.5 12L6 15.5 9.5 19" />,
);
export const NextIcon = icon(<path d="M5 12h13M13 7l5 5-5 5" />);
export const FindIcon = icon(
  <Fragment>
    <circle cx="11" cy="11" r="6.5" />
    <path d="M16 16l4 4" />
  </Fragment>,
);

/** Battery outline with proportional fill, or a bolt while charging. */
export function BatteryIcon(
  handle: Handle<{ percent?: number | undefined; isCharging?: boolean | undefined }>,
) {
  return () => {
    let { isCharging, percent } = handle.props;
    let clamped = percent === undefined ? undefined : Math.max(0, Math.min(100, percent));
    let fillWidth =
      clamped !== undefined && clamped > 0
        ? Math.max(1.5, (clamped / 100) * 11).toFixed(1)
        : undefined;
    return (
      <Icon>
        {isCharging ? (
          <Fragment>
            <path d="M15 7h1a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-2" />
            <path d="M6 7H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h1" />
            <path d="m11 7-3 5h4l-3 5" />
            <path d="M21 10v4" />
          </Fragment>
        ) : (
          <Fragment>
            <rect x="2" y="7" width="16" height="10" rx="2" />
            <path d="M21 10v4" />
            {fillWidth && (
              <rect
                x="4.5"
                y="9.5"
                width={fillWidth}
                height="5"
                rx="0.8"
                fill="currentColor"
                stroke="none"
              />
            )}
          </Fragment>
        )}
      </Icon>
    );
  };
}

/** One for each part of the window. */
export const viewIcons: Record<(typeof views)[number], ReturnType<typeof icon>> = {
  said: icon(<path d="M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z" />),
  connections: icon(
    <path d="M12 21v-4M9 8V3M15 8V3M18 8v4.5a4.5 4.5 0 0 1-4.5 4.5h-3A4.5 4.5 0 0 1 6 12.5V8z" />,
  ),
  "runs-on": icon(
    <Fragment>
      <rect x="3" y="4" width="18" height="7" rx="2" />
      <rect x="3" y="13" width="18" height="7" rx="2" />
      <path d="M7 7.5h.01M7 16.5h.01" />
    </Fragment>,
  ),
  settings: icon(
    <Fragment>
      <path d="M3 7h9M18 7h3M3 17h3M12 17h9" />
      <circle cx="15" cy="7" r="3" />
      <circle cx="9" cy="17" r="3" />
    </Fragment>,
  ),
};
