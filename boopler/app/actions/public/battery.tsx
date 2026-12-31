import { css, type Handle } from "remix/component";

import type { Texts } from "../../locales/en.ts";
import { isLowBattery, type Battery } from "../../state.ts";
import { BatteryIcon } from "./icons.tsx";
import { unseen } from "./looks.ts";

export type BatteryTexts = Pick<Texts["him"], "battery" | "batteryLow" | "percent" | "charging">;

export function batteryLabel(battery: Battery, text: BatteryTexts): string {
  if (battery.isCharging) return text.charging(battery.percent);
  if (battery.percent === undefined) return "";
  return isLowBattery(battery) ? text.batteryLow(battery.percent) : text.battery(battery.percent);
}

const styles = {
  readout: css({
    display: "inline-flex",
    alignItems: "center",
    gap: "0.35em",
    fontSize: "0.95em",
    fontVariantNumeric: "tabular-nums",
    color: "var(--secondary-foreground)",
    "& > svg": { width: "1.18em", height: "1.18em", flex: "none" },
    "&[data-low]": {
      padding: "0.08em 0.55em 0.1em 0.42em",
      borderRadius: "1.2em",
      background: "color-mix(in oklab, var(--destructive) 12%, transparent)",
      color: "var(--destructive)",
      fontWeight: 500,
    },
  }),
  compact: css({
    display: "inline-flex",
    alignItems: "center",
    gap: "0.28em",
    fontSize: "0.82em",
    fontVariantNumeric: "tabular-nums",
    color: "var(--muted-foreground)",
    whiteSpace: "nowrap",
    "& > svg": { width: "1.2em", height: "1.2em", flex: "none" },
    "&[data-low]": {
      padding: "0.1em 0.45em 0.1em 0.35em",
      borderRadius: "1em",
      background: "color-mix(in oklab, var(--destructive) 13%, transparent)",
      color: "var(--destructive)",
      fontWeight: 500,
    },
  }),
  lowDot: css({
    position: "absolute",
    top: "0.22em",
    right: "0.22em",
    width: "0.52em",
    height: "0.52em",
    borderRadius: "50%",
    background: "var(--low-battery, #e0301e)",
    boxShadow: "0 0 0 0.12em var(--background)",
    pointerEvents: "none",
  }),
};

export const lowBatteryDot = styles.lowDot;

/** Clear battery readout with icon for the selected Boopler card (desktop and phone). */
export function BatteryReadout(handle: Handle<{ battery: Battery; text: BatteryTexts }>) {
  return () => {
    let { battery, text } = handle.props;
    let label = batteryLabel(battery, text);
    if (!label) return null;
    let isLow = isLowBattery(battery);
    return (
      <span data-low={isLow ? "" : undefined} mix={styles.readout}>
        <BatteryIcon percent={battery.percent} isCharging={battery.isCharging} />
        <span>{label}</span>
      </span>
    );
  };
}

/** Compact, unobtrusive battery percentage / charging / low badge for lists. */
export function BatteryCompact(handle: Handle<{ battery: Battery; text: BatteryTexts }>) {
  return () => {
    let { battery, text } = handle.props;
    let label = batteryLabel(battery, text);
    if (!label) return null;
    let isLow = isLowBattery(battery);
    return (
      <span data-low={isLow ? "" : undefined} title={label} mix={styles.compact}>
        {(battery.isCharging || isLow) && (
          <BatteryIcon percent={battery.percent} isCharging={battery.isCharging} />
        )}
        {battery.percent !== undefined && (
          <span aria-hidden="true">{text.percent(battery.percent)}</span>
        )}
        <span mix={unseen}>{label}</span>
      </span>
    );
  };
}
