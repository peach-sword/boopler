import { css, Fragment, on, ref, type Handle, type RemixNode } from "remix/component";

import { mergeStyles } from "#remixcn/lib/styles.ts";
import { button } from "#remixcn/ui/button.tsx";
import { input } from "#remixcn/ui/input.tsx";
import { radio, radioGroup } from "#remixcn/ui/radio-group.tsx";
import {
  ais,
  onlyKnowsText,
  type Action,
  type Ai,
  type Refusal,
  type SignInAi,
} from "../../state.ts";
import { Hearing } from "./hearing.tsx";
import { BinIcon, CheckIcon, LeaveIcon, NextIcon, OutIcon, SwapIcon } from "./icons.tsx";
import { act } from "./live.ts";
import { LocalChoice, problemText } from "./local-ai.tsx";
import { OtherChoice } from "./other-ai.tsx";
import {
  columns,
  heading,
  tag,
  narrow,
  rows,
  rowStyles,
  sheet,
  slim,
  view,
  warning,
  wholeRow,
} from "./looks.ts";
import { AbovePlate, belowPlate, Plate, plate, plateTray, TrayOpener, TrayRow } from "./plate.tsx";
import { troubleText } from "./room.tsx";
import { doesntTrain, isGoogle, pageOf, trainingPages } from "./shared.tsx";
import { Waiting, Wrong } from "./signs.tsx";
import { Voices } from "./voices.tsx";

/** Where people get a key, and where they switch on the credit that pays for it. */
const keyPages: Partial<Record<Ai, { credit?: string; key: string }>> = {
  openai: { key: "https://platform.openai.com/api-keys" },
  claude: {
    credit: "https://claude.ai/settings/billing",
    key: "https://platform.claude.com/keys/api-keys",
  },
  mistral: { key: "https://console.mistral.ai/api-keys" },
};

/** Where people see how much of their plan is left. OpenAI wants a link to its page here. */
const usagePages: Partial<Record<Ai, string>> = {
  chatgpt: "https://chatgpt.com/settings/usage",
  claude: "https://platform.claude.com/spending/billing",
  mistral: "https://admin.mistral.ai/subscription",
};

const styles = {
  // Its line below the name needs the height in a narrow window, too.
  ai: css(
    mergeStyles(rowStyles, {
      minHeight: "4.1em",
      "&:has(:enabled)": wholeRow,
      [narrow]: { minHeight: "4.1em" },
    }),
  ),
  below: css({
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: "0.9em",
    paddingBottom: "1.2em",
    color: "var(--secondary-foreground)",
  }),
  buttons: css({
    display: "flex",
    flexWrap: "wrap",
    gap: "0.6em",
    "&:empty": { display: "none" },
  }),
  /** Each one with its number, what there is to do, and the button for it. */
  steps: css({
    display: "grid",
    counterReset: "step",
    "& > li": {
      counterIncrement: "step",
      display: "grid",
      gridTemplateColumns: "1em minmax(0, 1fr) auto",
      alignItems: "baseline",
      gap: "0 0.8em",
      padding: "0.85em 0",
    },
    "& > li:first-child": { paddingTop: 0 },
    "& > li:last-child": { paddingBottom: 0 },
    "& > li::before": {
      content: "counter(step)",
      color: "var(--muted-foreground)",
      fontSize: "1.2em",
      fontWeight: 300,
      fontVariantNumeric: "tabular-nums",
    },
    [slim]: {
      "& > li": { gridTemplateColumns: "1em minmax(0, 1fr)" },
      "& > li > a": { gridColumn: 2, justifySelf: "end", marginTop: "0.6em" },
    },
  }),
  step: css({ color: "var(--foreground)", textAlign: "start" }),
  /** The field and its button stand below their name. */
  field: css({
    gridColumn: "2 / -1",
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    gap: "0.6em",
    marginTop: "0.6em",
    "& > small": { gridColumn: "1 / -1", fontSize: "0.96em", color: "var(--muted-foreground)" },
    [slim]: { gridTemplateColumns: "minmax(0, 1fr)", "& > button": { justifySelf: "end" } },
  }),
  /** Large and light, as everything that he says. */
  hello: css({
    color: "var(--foreground)",
    fontSize: "1.3em",
    fontWeight: 300,
    letterSpacing: "-0.03em",
    "& > small": {
      color: "var(--muted-foreground)",
      fontSize: "0.77em",
      fontWeight: 400,
      letterSpacing: "-0.015em",
      whiteSpace: "nowrap",
    },
  }),
  fact: css({
    margin: "1.1em 0 3em",
    "& > b": { fontSize: "1.5em", fontWeight: 300, letterSpacing: "-0.03em" },
    "& > button": { marginTop: "0.9em" },
  }),
  about: css({
    maxWidth: "24em",
    marginTop: "0.25em",
    color: "var(--muted-foreground)",
    textWrap: "pretty",
  }),
};

const link = (href: string, label: RemixNode) => (
  <a href={href} target="_blank" rel="noreferrer">
    {label}
  </a>
);
const secondButton = (label: string, onClick: () => void, icon?: RemixNode) => (
  <button key={label} type="button" mix={[button({ variant: "secondary" }), on("click", onClick)]}>
    {icon}
    {label}
  </button>
);

/** Which AI he runs on, where people's words go, and what it costs. */
export function RunsOn(handle: Handle<{ isOpen: boolean }>) {
  /** What somebody wants to give him, and hasn't finished yet. */
  let asked: Ai | undefined;
  /** What he ran on when somebody asked. Once that's something else, there's nothing left to do. */
  let askedFrom = "";
  let isBusy = false;
  let refusal: Refusal | undefined;
  let wasOpened: string | undefined;
  /** Any other AI with an address and a key, instead of the sign-in at OpenRouter. */
  let isByHand = false;

  function show() {
    if (!handle.signal.aborted) void handle.update();
  }

  function runningOn() {
    let { account, ai, keys, local, other } = pageOf(handle).state.runsOn;
    return JSON.stringify([ai, keys.includes(ai), account, local.used, other]);
  }

  function ask(ai: Ai | undefined) {
    asked = ai;
    askedFrom = runningOn();
    isByHand = false;
    // Nobody looks around on this computer before somebody asks for it.
    if (ai === "local") void run({ do: "find-local" });
  }

  /** The page of the sign-in only opens here, where somebody asked for it. */
  function signIn(ai: SignInAi, isOther = false) {
    ask(ai);
    void run({ do: "sign-in", ai, isOther });
  }

  function askByHand() {
    ask("otherKey");
    isByHand = true;
    show();
  }

  async function run(action: Action) {
    refusal = undefined;
    isBusy = true;
    show();
    let answer = await act(action);
    isBusy = false;
    if (!answer.ok) refusal = answer.why;
    show();
    return answer;
  }

  function choose(ai: Ai) {
    refusal = undefined;
    let isReady = ai === "practice" || pageOf(handle).state.runsOn.keys.includes(ai);
    if (isReady) return void run({ do: "run-on", ai });
    ask(asked === ai ? undefined : ai);
    show();
  }

  function stop() {
    let { local, signingIn } = pageOf(handle).state.runsOn;
    if (signingIn) void act({ do: "stop-signing-in" });
    if (local.getting) void act({ do: "stop-getting-local" });
    ask(undefined);
    show();
  }

  /** The button on a plate. */
  const take = (
    icon: RemixNode,
    label: string,
    onClick: () => void,
    variant: "default" | "secondary" = "secondary",
  ) => (
    <button type="button" disabled={isBusy} mix={[button({ variant }), on("click", onClick)]}>
      {icon}
      {label}
    </button>
  );

  /** The page belongs to OpenAI or to OpenRouter, so it opens in the browser of the person. */
  function openSignIn() {
    let { signingIn } = pageOf(handle).state.runsOn;
    let url = signingIn?.step === "page" ? signingIn.url : undefined;
    if (!url || url === wasOpened || asked !== signingIn?.ai) return;
    wasOpened = url;
    handle.queueTask(() => void window.open(url, "_blank", "noopener"));
  }

  return () => {
    let { state, text } = pageOf(handle);
    let { connections, runsOn } = state;
    let { cost, hello, signingIn } = runsOn;
    let words = text.runsOn;
    let has = (ai: Ai) => ai === "practice" || runsOn.keys.includes(ai);
    if (askedFrom !== runningOn()) asked = undefined;
    openSignIn();
    // Before somebody gives him an AI, the page says what that would mean.
    let shown = asked ?? runsOn.ai;
    let isSettingUp = asked !== undefined || !has(runsOn.ai);
    // A large download goes on when somebody closes the page, and shows again when they come back.
    let isOpen = (ai: Ai) =>
      asked === ai ||
      (runsOn.ai === ai && !has(ai)) ||
      (ai === "local" && runsOn.local.getting !== undefined) ||
      // There's nothing to do with the one that he runs on, so here's what else there is.
      (ai === "local" && runsOn.ai === ai && runsOn.local.problem === "cant-run");
    let { local, other } = runsOn;
    // Somebody uses local AI in a program that could also send their words somewhere else.
    let isUnsure = runsOn.ai === "local" && local.used?.kind === "found" && !local.used.staysHere;
    let isElsewhere = runsOn.ai === "otherKey" && other?.isElsewhere === true;
    // Its row says that already.
    let isSaid = isElsewhere && refusal === "elsewhere";
    let why = refusal && !isSaid && text.refusals[refusal];
    /** What somebody can also do, below the plate. */
    let buttons = (...all: RemixNode[]) => <div mix={styles.buttons}>{all.filter(Boolean)}</div>;

    /** One button. The rest happens on the page of OpenAI or of OpenRouter. */
    let signInTo = (ai: SignInAi) => {
      let its = signingIn?.ai === ai ? signingIn : undefined;
      let isWaiting = its?.step === "page";
      let isChatGpt = ai === "chatgpt";
      let isOver = isChatGpt && runsOn.ai === ai;
      let wrong = why || (its?.step === "failed" && words.signInFailed[its.why]);
      let start = (variant?: "secondary") => (
        <button
          type="button"
          disabled={isBusy}
          mix={[button(variant ? { variant } : {}), on("click", () => signIn(ai))]}
        >
          <NextIcon />
          {isChatGpt ? words.withChatGpt : words.other.signIn}
        </button>
      );
      let says = isChatGpt ? words.onlyForYou : words.other.openRouter;
      return (
        <div mix={styles.below}>
          <div mix={plateTray}>
            <AbovePlate wrong={wrong || (isOver && !isWaiting && text.trouble.signedOut)}>
              {isWaiting ? words.almost : isByHand ? words.other.byHand : words.easy}
            </AbovePlate>
            {its?.step === "page" ? (
              <Plate key="page" name={words.allow} says={words.isOpenThere[ai]}>
                <a
                  href={its.url}
                  target="_blank"
                  rel="noreferrer"
                  mix={button({ variant: "secondary" })}
                >
                  <OutIcon />
                  {words.openAgain}
                </a>
              </Plate>
            ) : isByHand && !isChatGpt ? (
              <OtherChoice key="by-hand" isBusy={isBusy} run={run} />
            ) : (
              <Plate key="start" name={isChatGpt ? words.atOpenAi : "OpenRouter"} says={says}>
                {start()}
              </Plate>
            )}
            {!isChatGpt && !isWaiting && (
              <ul mix={belowPlate}>
                {isByHand ? (
                  <TrayRow key="sign-in" name="OpenRouter" says={says}>
                    {start("secondary")}
                  </TrayRow>
                ) : (
                  <TrayOpener key="by-hand" isOpen={false} onToggle={askByHand}>
                    {words.other.byHand}
                  </TrayOpener>
                )}
              </ul>
            )}
          </div>
          {buttons(
            isChatGpt &&
              runsOn.wasSignedIn &&
              !isWaiting &&
              secondButton(words.otherAccount, () => signIn(ai, true), <SwapIcon />),
            (!isOver || isWaiting) && secondButton(words.stop, stop),
          )}
        </div>
      );
    };

    let step = (href: string, name: string, line?: string) => (
      <li>
        <b mix={[rows.name, styles.step]}>
          {name}
          {line && <small mix={rows.line}>{line}</small>}
        </b>
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          aria-label={`${words.open}: ${name}`}
          mix={button({ variant: "secondary" })}
        >
          <OutIcon />
          {words.open}
        </a>
      </li>
    );
    let keyFor = (ai: Ai, { credit, key }: { credit?: string; key: string }) => (
      <div mix={styles.below}>
        <div mix={plateTray}>
          <AbovePlate>{words.steps(credit ? 3 : 2)}</AbovePlate>
          <form
            mix={[
              plate,
              on("submit", (event) => {
                event.preventDefault();
                let given = new FormData(event.currentTarget).get("key");
                void run({ do: "save-key", ai, key: String(given) });
              }),
            ]}
          >
            <ol mix={styles.steps}>
              {credit && step(credit, words.switchOnCredit, words.creditLine)}
              {step(key, words.makeKey)}
              <li>
                <label for={`${handle.id}-key`} mix={[rows.name, styles.step]}>
                  {words.putKey}
                </label>
                <div mix={styles.field}>
                  <input
                    id={`${handle.id}-key`}
                    type="password"
                    name="key"
                    autoComplete="off"
                    spellcheck={false}
                    required
                    aria-invalid={why ? "true" : undefined}
                    aria-describedby={`${handle.id}-key-line`}
                    mix={[
                      input(),
                      ref((node: HTMLInputElement) => node.focus({ preventScroll: true })),
                    ]}
                  />
                  <button type="submit" disabled={isBusy} mix={button()}>
                    {isBusy ? <Waiting /> : <CheckIcon />}
                    {isBusy ? words.checking : words.save}
                  </button>
                  <small id={`${handle.id}-key-line`} role={why ? "alert" : undefined}>
                    {why ? <Wrong>{why}</Wrong> : words.stays}
                  </small>
                </div>
              </li>
            </ol>
          </form>
        </div>
        {buttons(secondButton(words.stop, stop))}
      </div>
    );

    let setUp = (ai: Ai) => {
      if (ai === "chatgpt" || ai === "otherKey") return signInTo(ai);
      if (ai === "local")
        return (
          <div mix={styles.below}>
            <LocalChoice
              isAsked={asked === "local"}
              isBusy={isBusy}
              refused={why}
              run={(action) => void run(action)}
            />
            {buttons((asked === "local" || local.getting) && secondButton(words.stop, stop))}
          </div>
        );
      let pages = keyPages[ai];
      return pages ? keyFor(ai, pages) : null;
    };

    let takeAway = () => void run({ do: "remove-key", ai: runsOn.ai });
    /** What he runs on, on the same plate on which somebody has picked it. */
    let usedPlate = (ai: Ai, says: string) => {
      let { used } = local;
      if (ai === "local" && used) {
        let ours = local.own.find(({ id }) => id === used.id);
        let bytes = ours?.bytes ?? local.found?.find(({ id }) => id === used.id)?.bytes;
        let quiet = ours && words.local.by(ours.maker);
        if (used.kind === "found" && used.program)
          quiet = words.local[used.is === "file" ? "from" : "in"](used.program);
        return (
          <Plate
            key="used"
            name={used.name}
            size={bytes === undefined ? undefined : words.local.bytes(bytes)}
            quiet={quiet}
            says={says}
          >
            {take(<SwapIcon />, words.local.other, () => ask("local"))}
          </Plate>
        );
      }
      if (ai === "otherKey" && other)
        return (
          <Plate
            key="used"
            name={other.model}
            quiet={words.other.at(new URL(other.address).hostname)}
            says={says}
          >
            {isElsewhere
              ? take(
                  <CheckIcon />,
                  text.links.atHome,
                  () => void run({ do: "know-network" }),
                  "default",
                )
              : take(<SwapIcon />, words.other.otherModel, askByHand)}
          </Plate>
        );
      let isChatGpt = ai === "chatgpt";
      return (
        <Plate
          key="used"
          name={isChatGpt ? (runsOn.account ?? words.ais.chatgpt.name) : words.yourKey}
          quiet={isChatGpt ? words.yourAccount : words.inKeyring}
          says={says}
        >
          {isChatGpt
            ? take(<LeaveIcon />, words.signOut, takeAway)
            : take(<BinIcon />, words.remove, takeAway)}
        </Plate>
      );
    };
    /** His first words, what he runs on, what's still missing, and how to take it away again. */
    let inUse = (ai: Ai) => {
      let its = hello?.ai === ai && !isElsewhere ? hello : undefined;
      let wrong = isElsewhere && text.refusals.elsewhere;
      if (its?.step === "failed")
        wrong = (ai === "local" && problemText(pageOf(handle))) || troubleText(ai, its.code, text);
      let test = its?.step === "said" && its.test;
      let says = [
        its?.step === "said" && its.isSlow && words.local.slow,
        test === "running" ? words.testing : test && words.tested(test.right, test.all),
        ai === "local" && local.used?.kind === "found" && local.used.canLink && words.local.linked,
      ];
      return (
        <div mix={styles.below}>
          <div mix={plateTray}>
            <AbovePlate wrong={wrong}>
              {its?.step === "asking" && words.checking}
              {its?.step === "said" && (
                <span mix={styles.hello}>
                  {text.quote(its.says)} <small>{words.after(its.seconds)}</small>
                </span>
              )}
            </AbovePlate>
            {usedPlate(ai, says.filter(Boolean).join(" "))}
            {(onlyKnowsText(ai) || runsOn.voices) && (
              <ul mix={belowPlate}>
                {onlyKnowsText(ai) && (
                  <Hearing isBusy={isBusy} run={(action) => void run(action)} />
                )}
                {runsOn.voices && <Voices key={runsOn.voices.of} {...runsOn.voices} />}
              </ul>
            )}
          </div>
          {buttons(
            ai === "local" &&
              local.used?.kind === "own" &&
              secondButton(words.local.delete, takeAway, <BinIcon />),
            ai === "otherKey" && secondButton(words.remove, takeAway, <BinIcon />),
          )}
        </div>
      );
    };

    let trainingPage = trainingPages[shown];
    // Also while it's switched off. Whoever switches it on again doesn't come past here.
    let hasGoogle = connections.some(({ service }) => isGoogle(service));
    let isAsked = shown !== runsOn.ai;
    let usagePage = usagePages[shown];
    let isAnywhere = shown === "local" && isUnsure;
    let hasOthers = local.found?.some(({ staysHere }) => !staysHere) === true;
    let isEither = shown === "local" && isAsked && hasOthers;
    let where = words.where[isAnywhere ? "unsure" : isEither ? "either" : shown];
    // Only its own page says what it costs.
    let isUnknown = isAnywhere || shown === "otherKey";

    return (
      <section aria-label={text.menu["runs-on"]} mix={[view(handle.props.isOpen), sheet, columns]}>
        <div>
          <h1 id={`${handle.id}-ai`} mix={heading}>
            {words.ai}
          </h1>
          {/* It only counts as chosen once the program says so. Until then, the group keeps the one that he runs on. */}
          <div
            aria-labelledby={`${handle.id}-ai`}
            mix={[
              radioGroup({ value: runsOn.ai }),
              on("change", (event) => {
                let { name, value } = event.target as HTMLInputElement;
                if (name === "ai") choose(value as Ai);
              }),
            ]}
          >
            <ul mix={rows.list}>
              {ais.map((ai) => {
                let isUsed = ai === runsOn.ai;
                let isWorking = runsOn.working.includes(ai);
                let { line, name } = words.ais[ai];
                // OpenAI wants people to see that.
                if (isUsed && ai === "chatgpt" && has(ai)) line = words.usesPlan;
                if (isUsed && ai === "local" && has(ai))
                  line = words.local[isUnsure ? "unsure" : "stays"];
                return (
                  <li key={ai} data-off={isWorking ? undefined : ""} mix={rows.item}>
                    <label mix={styles.ai}>
                      <input
                        type="radio"
                        name="ai"
                        value={ai}
                        checked={isUsed}
                        disabled={!isWorking}
                        mix={radio()}
                      />
                      <b mix={rows.name}>
                        {name}
                        <small mix={rows.line}>{line}</small>
                      </b>
                      {!isWorking && <small mix={tag}>{text.notYet}</small>}
                    </label>
                    {isOpen(ai) && setUp(ai)}
                    {isUsed && !isOpen(ai) && ai !== "practice" && inUse(ai)}
                  </li>
                );
              })}
            </ul>
          </div>
          <p role="alert" mix={warning}>
            {!isSettingUp && why && <Wrong>{why}</Wrong>}
          </p>
        </div>
        <div>
          <h1 mix={heading}>{words.words}</h1>
          <div mix={styles.fact}>
            <b>{where.go}</b>
            <p mix={styles.about}>{where.line}</p>
            {trainingPage && (
              <p mix={styles.about}>
                {words.trains[shown === "mistral" ? "mistral" : "chatgpt"]}{" "}
                {hasGoogle && (isAsked || runsOn.mayTrain) && `${words.notWithGoogle} `}
                {link(trainingPage, words.switchOff)}
              </p>
            )}
            {hasGoogle && !isAsked && runsOn.mayTrain && (
              <Fragment>
                {!trainingPage && <p mix={styles.about}>{words.maybeWithGoogle}</p>}
                {doesntTrain(runsOn, text)}
              </Fragment>
            )}
          </div>
          <h1 mix={heading}>{words.month}</h1>
          <div mix={styles.fact}>
            {usagePage ? (
              <Fragment>
                <b>{words.noExtra}</b>
                <p mix={styles.about}>
                  {words.covered[shown === "claude" ? "claude" : "plan"]}{" "}
                  {link(usagePage, words.usage)}
                </p>
              </Fragment>
            ) : shown === "openai" && runsOn.ai === "openai" ? (
              <Fragment>
                <b>{words.dollars(cost.dollars)}</b>
                <p mix={styles.about}>{words.minutes(Math.round(cost.minutes))}</p>
                {cost.isMore && <p mix={styles.about}>{words.isMore}</p>}
                <p mix={styles.about}>
                  {cost.isOver ? words.isOver(cost.limit) : words.limit(cost.limit)}
                </p>
              </Fragment>
            ) : (
              <Fragment>
                <b>{isUnknown ? words.depends : words.dollars(0)}</b>
                <p mix={styles.about}>
                  {shown === "openai" && words.limit(cost.limit)}
                  {isUnknown && words.dependsLine}
                  {shown !== "openai" && !isUnknown && words.free}
                </p>
              </Fragment>
            )}
            {runsOn.trouble && (
              <p mix={styles.about}>{troubleText(runsOn.ai, runsOn.trouble.code, text)}</p>
            )}
          </div>
          <h1 mix={heading}>{words.computer}</h1>
          <div mix={styles.fact}>
            <b>{runsOn.computer}</b>
            <p mix={styles.about}>{words.computerLine}</p>
          </div>
        </div>
      </section>
    );
  };
}
