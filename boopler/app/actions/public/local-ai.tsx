import { css, on, ref, type Handle, type RemixNode } from "remix/component";

import { button } from "#remixcn/ui/button.tsx";
import type { Action, FoundAi, OwnAi } from "../../state.ts";
import { AgainIcon, CheckIcon, GetIcon, StopIcon } from "./icons.tsx";
import { tag } from "./looks.ts";
import { AbovePlate, belowPlate, Plate, plateTray, TrayOpener, TrayRow } from "./plate.tsx";
import { comesIntoView, pageOf, type Shared } from "./shared.tsx";
import { Waiting } from "./signs.tsx";

const styles = {
  now: css({ fontStyle: "normal" }),
};

export interface LocalChoiceProps {
  /** Somebody has just opened the row. It can also be open because of a download. */
  isAsked: boolean;
  isBusy: boolean;
  /** Why the program has just said no. */
  refused: string | false | undefined;
  run: (action: Action) => void;
}

/** One AI, whether somebody already has it or he'd bring it himself. Or a program that somebody has to open first. */
interface Shown {
  id: string;
  name: string;
  /** Who made it, or the program that it belongs to. Only the one on the plate has a line for that. */
  whose: string;
  /** Without `whose`, the first sentence says that. */
  says: string;
  bytes?: number | undefined;
  /** What's on its button, and what happens then. */
  icon: RemixNode;
  label: string;
  action: Action;
}

/** They have models, but they aren't programs that one could open. */
const isOnlyFolder = (program: string) => ["", "Hugging Face", "llama.cpp"].includes(program);
/** What's wrong with one of the AIs on this computer. */
export function problemText({ state, text }: Shared) {
  let { problem, used } = state.runsOn.local;
  let words = text.runsOn.local;
  if (problem !== "cant-run") return problem && words.problems[problem];
  return used?.kind === "found" && words.cantRun(used.name, used.program);
}

const sentences = (...all: (string | false | undefined)[]) => all.filter(Boolean).join(" ");
/** `home-llm` never comes apart at its hyphen. */
const whole = (name: string) => name.replaceAll("-", "\u2011");

/** The AIs on this computer: what somebody already has, and what he brings himself. One of them is the one that he suggests. */
export function LocalChoice(handle: Handle<LocalChoiceProps>) {
  let isMoreOpen = false;

  const words = () => pageOf(handle).text.runsOn.local;
  const local = () => pageOf(handle).state.runsOn.local;

  function yours({ bytes, id, is, name, program, runsThem, staysHere }: FoundAi): Shown {
    let { pick } = local();
    let its = whole(program);
    let why = pick?.id === id && words().why[pick.why];
    let file = isOnlyFolder(program) ? !why && program && words().fromToo(its) : words().file(its);
    let running = !why && is === "running" && words().running(its);
    return {
      id,
      name,
      whose: program && (is === "file" ? words().from : words().in)(program),
      says: sentences(
        why,
        is === "file" ? file : running || (!why && program && words().inToo(its)),
        !staysHere && words()[runsThem ? "others" : "cantTell"],
      ),
      bytes,
      icon: <CheckIcon />,
      label: words().use,
      action: { do: "use-local", id },
    };
  }

  function ours({ bytes, id, isHere, isQuick, isSmall, maker, name }: OwnAi): Shown {
    let { asleep, own, pick } = local();
    let isFirst = own[0]!.id === id;
    // Somebody has local AI already, or only has to open its program.
    let isSecond = isFirst && (pick !== undefined || asleep.length > 0);
    let offer = words().offer({
      isSmall,
      isQuick,
      hasBetter: isFirst && own.length > 1,
      isBetter: !isFirst,
      isSecond,
    });
    return {
      id,
      name,
      whose: words().by(maker),
      says: sentences(isSecond && words().byToo(maker), isHere ? words().isHere : offer),
      bytes,
      icon: isHere ? <CheckIcon /> : <GetIcon />,
      label: isHere ? words().use : words().get,
      action: { do: "use-local", id },
    };
  }

  /** Once somebody has opened it, he finds what's there. */
  const closed = (program: string): Shown => ({
    id: `closed ${program}`,
    name: local().found?.some((one) => one.program === program)
      ? words().asleepToo(program)
      : words().asleep(program),
    whose: "",
    says: words().open(program),
    icon: <AgainIcon />,
    label: words().lookAgain,
    action: { do: "find-local" },
  });

  function take({ action, icon, id, label, name }: Shown, variant: "default" | "secondary") {
    let { ai, local: its } = pageOf(handle).state.runsOn;
    if (ai === "local" && its.used?.id === id)
      return <em mix={[styles.now, tag]}>{words().now}</em>;
    return (
      <button
        type="button"
        aria-label={`${label}: ${name}`}
        disabled={handle.props.isBusy}
        mix={[button({ variant }), on("click", () => handle.props.run(action))]}
      >
        {icon}
        {label}
      </button>
    );
  }

  function plate(one: Shown) {
    let { getting } = local();
    let its = getting?.id === one.id ? getting : undefined;
    let says = one.says;
    if (its) says = its.done < its.bytes ? words().goesOn : words().almostReady;
    return (
      <Plate
        key={one.id}
        name={one.name}
        size={
          its
            ? words().soFar(its.done, its.bytes)
            : one.bytes === undefined
              ? undefined
              : words().bytes(one.bytes)
        }
        quiet={one.whose}
        says={says}
        loaded={its && its.done / its.bytes}
      >
        {its ? (
          <button
            type="button"
            mix={[
              button({ variant: "secondary" }),
              on("click", () => handle.props.run({ do: "stop-getting-local" })),
            ]}
          >
            <StopIcon />
            {words().stopGetting}
          </button>
        ) : (
          take(one, "default")
        )}
      </Plate>
    );
  }

  const row = (one: Shown) => (
    <TrayRow
      key={one.id}
      name={one.name}
      size={one.bytes === undefined ? undefined : words().bytes(one.bytes)}
      says={one.says}
    >
      {take(one, "secondary")}
    </TrayRow>
  );

  return (): RemixNode => {
    let { asleep, found, getting, own, pick, problem } = local();
    // Whoever sees one thing first shouldn't lose it to another one a moment later.
    if (!found && !getting)
      return (
        <p aria-live="polite">
          <Waiting /> {words().looking}
        </p>
      );

    // What somebody uses already comes first, also if they have to open its program for that.
    let has = [...(found ?? []).map(yours), ...asleep.map(closed)];
    let brings = own.map(ours);
    let all = [...has, ...brings];
    let first =
      all.find(({ id }) => id === (getting?.id ?? pick?.id)) ??
      (asleep[0] ? all.find(({ id }) => id === `closed ${asleep[0]}`) : brings[0]);
    let more = has.filter((one) => one !== first);
    let others = brings.filter((one) => one !== first);
    let isTheirs = first && has.includes(first);
    // Whoever has never heard of local AI sees one suggestion, and why that's nothing to worry about.
    let isOnly = first && more.length + others.length === 0;
    let above = isTheirs
      ? words().have
      : isOnly
        ? words().free
        : first
          ? undefined
          : words().tooSmall;

    return (
      <div mix={[plateTray, ...(handle.props.isAsked ? [ref(comesIntoView)] : [])]}>
        <AbovePlate wrong={problem ? problemText(pageOf(handle)) : handle.props.refused}>
          {above}
        </AbovePlate>
        {first && plate(first)}
        <ul mix={belowPlate}>
          {more.length > 0 && (
            <TrayOpener
              key="more"
              isOpen={isMoreOpen}
              onToggle={() => {
                isMoreOpen = !isMoreOpen;
                void handle.update();
              }}
            >
              {words().more(more.length)}
            </TrayOpener>
          )}
          {isMoreOpen && more.map(row)}
          {others.map(row)}
        </ul>
      </div>
    );
  };
}
