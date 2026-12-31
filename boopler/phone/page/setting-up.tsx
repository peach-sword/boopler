import { css, on, type Handle } from "remix/component";

import { mergeStyles } from "#remixcn/lib/styles.ts";
import { Light } from "../../app/actions/public/light.tsx";
import { inRoom, onWall, view } from "../../app/actions/public/looks.ts";
import { fingertip, Parts, RoomTiles } from "../../app/actions/public/picks.tsx";
import { rooms, type Room } from "../../app/state.ts";
import type { PhoneTexts } from "../locales/en.ts";
import type { PhoneBoopler, Step } from "../state.ts";
import { KeyForm, WifiForm, type TypedWifi } from "./forms.tsx";
import { actions, dusk, hanging, plate, says, wide } from "./looks.ts";
import { phoneOf } from "./shared.tsx";

const styles = {
  settingUp: css(
    mergeStyles(hanging, {
      zIndex: 1,
      // Four of them need more room than one.
      "&[data-step='which']": { "--up": "53%" },
    }),
  ),
};

/** What the app says about this step, above him. */
function saysAbout(step: Step, text: PhoneTexts): { title: string; line?: string } {
  switch (step.is) {
    case "key":
      return {
        title: text.key.title,
        line: step.problem ? text.key.problems[step.problem] : text.key.line,
      };
    case "press":
      if (step.for === "check") {
        if (step.problem) return text.check.problems[step.problem];
        return step.mayBeAwake ? text.check.lookingAwake : text.check;
      }
      return step.problem ? text.press.problems[step.problem] : text.press;
    case "sleep":
      return text.check.sleep;
    case "connecting":
      return { title: text.moment };
    case "which":
      return { title: text.adding.looksLike, line: text.adding.compare };
    case "wifi":
      if (step.joins) return { title: text.moment, line: text.wifi.joins(step.joins) };
      return {
        title: text.wifi.title,
        ...(step.problem && { line: text.wifi.problems[step.problem] }),
      };
    case "room":
      return step.room ? { title: text.moment, line: text.room.gives } : { title: text.room.title };
  }
}

const nextFree = (booplers: readonly PhoneBoopler[]): Room =>
  rooms.find((room) => booplers.every((one) => one.room !== room)) ?? "livingRoom";

/** Everything between "Add a Boopler" and his first conversation (or refreshing battery). He hangs on the wall the whole time, and his ring does what the real one does. */
export function SettingUp(handle: Handle<{ step: Step }>) {
  let typed: TypedWifi = { name: "", password: "", isOther: false };

  return () => {
    let { step } = handle.props;
    let { act, state, text } = phoneOf(handle);
    let { line, title } = saysAbout(step, text);
    let isAwakeCheck = step.is === "press" && step.for === "check" && step.mayBeAwake === true;
    let isBusy =
      step.is === "connecting" ||
      isAwakeCheck ||
      (step.is === "wifi" && step.joins !== undefined) ||
      (step.is === "room" && step.room !== undefined);
    let room = "room" in step ? step.room : undefined;
    let isCheck = step.is === "sleep" || ("for" in step && step.for === "check");
    let mayTryAgain = step.is === "press" && !step.isLooking;
    let showFingertip = step.is === "press" && step.isLooking && !step.mayBeAwake;

    return (
      <section
        data-step={step.is}
        data-light={isBusy ? "connecting" : undefined}
        aria-label={isCheck ? text.him.checkBattery : text.add}
        mix={[view(true), styles.settingUp]}
      >
        <span mix={[onWall.wall, inRoom(room ?? nextFree(state.booplers))]} />
        <span mix={dusk} />
        {step.is === "which" ? (
          <Parts
            key="parts"
            words={text.adding}
            onPick={(quarters) => act({ do: "looks-like", quarters })}
          />
        ) : (
          <div key="him" mix={[onWall.him, ...(showFingertip ? [fingertip] : [])]}>
            <Light />
          </div>
        )}
        <output mix={says.block}>
          <strong mix={says.title}>{title}</strong>
          {line && <small mix={says.line}>{line}</small>}
        </output>
        {step.is === "key" && (
          <div key="key" mix={plate}>
            <KeyForm step={step} />
          </div>
        )}
        {step.is === "which" && (
          <button
            key="none"
            type="button"
            mix={[wide.quiet, on("click", () => act({ do: "looks-like", quarters: 0 }))]}
          >
            {text.adding.noneOfThem}
          </button>
        )}
        {step.is === "wifi" && (
          // It stays while he tries, so what somebody has typed is still there afterwards.
          <div key="wifi" hidden={isBusy} mix={plate}>
            <WifiForm step={step} typed={typed} />
          </div>
        )}
        {step.is === "room" && !step.room && (
          <div key="room" mix={plate}>
            <RoomTiles
              names={text.rooms}
              onPick={(picked) => act({ do: "live-in", room: picked })}
            />
          </div>
        )}
        {step.is === "sleep" && (
          <button
            key="sleep-done"
            type="button"
            mix={[wide.primary, on("click", () => act({ do: "again" }))]}
          >
            {text.check.sleep.confirm}
          </button>
        )}
        {step.is === "press" && isAwakeCheck && step.isLooking && (
          <button
            key="exit-looking"
            type="button"
            mix={[wide.quiet, on("click", () => act({ do: "exit-setup" }))]}
          >
            {text.check.exitSetup}
          </button>
        )}
        {mayTryAgain &&
          (isAwakeCheck ? (
            <div key="check-retry" mix={actions}>
              {(step.is === "press" && step.problem === "taken"
                ? [
                    {
                      key: "exit-setup",
                      label: text.check.exitSetup,
                      do: "exit-setup" as const,
                      look: wide.primary,
                    },
                    {
                      key: "reopen",
                      label: text.check.reopen,
                      do: "again" as const,
                      look: wide.quiet,
                    },
                  ]
                : [
                    {
                      key: "reopen",
                      label: text.check.reopen,
                      do: "again" as const,
                      look: wide.primary,
                    },
                    {
                      key: "exit-setup",
                      label: text.check.exitSetup,
                      do: "exit-setup" as const,
                      look: wide.quiet,
                    },
                  ]
              ).map(({ do: action, key, label, look }) => (
                <button
                  key={key}
                  type="button"
                  mix={[look, on("click", () => act({ do: action }))]}
                >
                  {label}
                </button>
              ))}
            </div>
          ) : (
            <button
              key="again"
              type="button"
              mix={[wide.primary, on("click", () => act({ do: "again" }))]}
            >
              {text.press.again}
            </button>
          ))}
      </section>
    );
  };
}
