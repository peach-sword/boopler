import { Fragment, on, type Handle } from "remix/component";

import { button } from "#remixcn/ui/button.tsx";
import type { Action, HearingProblem } from "../../state.ts";
import { TrayRow } from "./plate.tsx";
import { pageOf } from "./shared.tsx";

export interface HearingProps {
  isBusy: boolean;
  run: (action: Action) => void;
}

/** How far one of the two things is that he can get for this computer. */
type Part =
  | { step: "missing" | "offered"; bytes: number; problem?: HearingProblem | undefined }
  | { step: "getting"; bytes: number; done: number }
  | { step: "trying" | "too-weak" | "too-slow" | "in-use" };

/**
 * What this computer needs so that he can hear and speak with an AI that only knows text, and better ears if it's strong enough. Each is a
 * row below the plate of his AI, with one button.
 */
export function Hearing(handle: Handle<HearingProps>) {
  return () => {
    let { isBusy, run } = handle.props;
    let { state, text } = pageOf(handle);
    let words = text.runsOn.hearing;
    let { bytes: sizeOf, soFar } = text.runsOn.local;
    let its = state.runsOn.hearing;
    let take = (label: string, action: Action, variant: "default" | "secondary" = "secondary") => (
      <button
        type="button"
        disabled={isBusy}
        mix={[button({ variant }), on("click", () => run(action))]}
      >
        {label}
      </button>
    );

    function row(
      key: "small" | "better",
      part: Part,
      { get, remove, used }: { get: Action; remove: Action; used: string },
    ) {
      let { name, says, trying } = words[key];
      switch (part.step) {
        case "getting":
          return (
            <TrayRow
              key={key}
              name={name}
              size={soFar(part.done, part.bytes)}
              says={words.goesOn}
              loaded={part.done / part.bytes}
            >
              {take(words.stop, { do: "stop-getting-hearing" })}
            </TrayRow>
          );
        case "trying":
          return <TrayRow key={key} name={name} says={trying} />;
        case "in-use":
          return (
            <TrayRow key={key} name={name} says={used}>
              {take(words.remove, remove)}
            </TrayRow>
          );
        case "too-slow":
          return <TrayRow key={key} name={name} says={words.tooSlow} />;
        case "too-weak":
          return (
            <TrayRow key={key} name={name} says={`${words.tooWeak} ${words.instead}`}>
              {take(words.again, get)}
            </TrayRow>
          );
        default:
          return (
            <TrayRow
              key={key}
              name={name}
              size={sizeOf(part.bytes)}
              says={part.problem ? words.problems[part.problem] : says}
            >
              {take(part.problem ? words.again : words.get, get, "default")}
            </TrayRow>
          );
      }
    }

    if (!its) return <TrayRow name={words.small.name} says={`${words.never} ${words.instead}`} />;
    let small = { get: { do: "get-hearing" }, remove: { do: "remove-hearing" }, used: "" } as const;
    if (its.step !== "ready") return row("small", its, small);
    return (
      <Fragment>
        {row("small", { step: "in-use" }, { ...small, used: words.works(its.seconds) })}
        {its.better &&
          row("better", its.better, {
            get: { do: "get-better-ears" },
            remove: { do: "leave-better-ears" },
            used: words.better.says,
          })}
      </Fragment>
    );
  };
}
