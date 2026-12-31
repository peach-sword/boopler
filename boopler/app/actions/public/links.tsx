import { css, Fragment, on, ref, type Handle } from "remix/component";

import type { Styles } from "#remixcn/lib/styles.ts";
import { button } from "#remixcn/ui/button.tsx";
import { input } from "#remixcn/ui/input.tsx";
import { switchControl } from "#remixcn/ui/switch.tsx";
import {
  type ConnectingFailure,
  type Connection,
  type ConnectionAction,
  type DeviceKind,
  type Service,
} from "../../../../shared/connections/types.ts";
import type { Texts } from "../../locales/en.ts";
import { limits, type Boopler, type Connectable, type Linked } from "../../state.ts";
import { Camera, type NoCamera } from "./camera.tsx";
import { MoreIcon, PlusIcon } from "./icons.tsx";
import { Items } from "./items.tsx";
import { act } from "./live.ts";
import {
  choice,
  columns,
  heading,
  keyForm,
  mini,
  narrow,
  opener,
  rows,
  sheet,
  view,
} from "./looks.ts";
import {
  comesIntoView,
  doesntTrain,
  intoView,
  isGoogle,
  pageOf,
  picturesOf,
  trainingPages,
} from "./shared.tsx";
import { nameOf } from "./side.tsx";

/** What people can connect by its name. A row is a promise, so only what works is here, and what will work once Google lets our app in. */
const home: Service[] = ["home-assistant", "sonos", "shelly"];
// A Mac knows the calendars of its person already, also Google's.
const day: Service[] = [
  "calendar",
  "reminders",
  "messages",
  "todoist",
  "notion",
  "google-calendar",
  "gmail",
];

/** What a service is called here, which can be another word than its own. */
export const serviceName = (service: Service, { links }: Texts) => links.names[service];

/** What the Mac itself asks people for, and the page in its settings where they can change their mind. */
const onMac = {
  calendar: "x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars",
  reminders: "x-apple.systempreferences:com.apple.preference.security?Privacy_Reminders",
  messages: "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation",
};
const isOnMac = (what: Connectable | undefined): what is keyof typeof onMac =>
  what !== undefined && what in onMac;

/** The guide for the one thing that people have to switch on in Home Assistant. */
const homeGuide = "https://www.home-assistant.io/integrations/mcp_server/";

/** Something that speaks MCP and has no name here. */
const anything = "anything";

/** Something at home with a code on it. */
const device = "devices";

/** It has no code, so it asks on its screen. Only a maker that lets us do that has a row: `LG.md` in `shared/connections`. */
const tv = "lg-tv";

/** All Shellys of a home are in one row, because many have twenty of them. */
const shelly = "shelly";

/** What people have to know or do, and the buttons for it. */
const stepStyles: Styles = {
  display: "flex",
  flexWrap: "wrap",
  alignItems: "center",
  justifyContent: "flex-end",
  gap: "0.4em 1em",
};

const styles = {
  name: css({
    ...opener,
    marginRight: "auto",
    // With a line below the name, the arrow stays beside the name.
    "&:has(small)": { alignItems: "flex-start" },
    "&:has(small) > svg": { marginTop: "0.2em" },
  }),
  /** Without a switch beside it, the whole row opens. */
  whole: css({ flex: 1 }),
  allowed: css({ display: "flex", gap: "0.45em" }),
  free: css({ cursor: "pointer" }),
  /** What comes with it stands below. The name and the switch are where every row has them, so they stay there once it goes. */
  knows: css({
    alignItems: "flex-start",
    paddingBlock: "1.3em 1.1em",
    "& > b": { marginTop: "0.1em" },
    "& small": { marginTop: "0.2em" },
    [narrow]: { paddingTop: "0.8em" },
  }),
  anything: css({
    "& > svg": { width: "1.7em", height: "1.7em", flex: "none", marginRight: "0.55em" },
  }),

  address: css({ paddingBottom: "1.4em" }),
  sees: css({
    display: "grid",
    gridColumn: "1 / -1",
    gap: "0.8em",
    marginBottom: "0.8em",
    color: "var(--secondary-foreground)",
  }),
  deviceName: css({ display: "grid", gap: "0.4em", width: "100%" }),
  /** The button is apart from the text, or one would read both as one sentence. */
  last: css({ ...stepStyles, gridColumn: "1 / -1", "& > p": { marginRight: "auto" } }),
  step: css({ ...stepStyles, paddingBottom: "1.4em" }),
  sure: css({ ...stepStyles, width: "100%" }),
  says: css({
    flex: "1 1 14em",
    textWrap: "pretty",
    color: "var(--secondary-foreground)",
    // More than one button comes below the text, and also what people can do about it themselves.
    "&[data-long]": { flexBasis: "100%" },
  }),
  trouble: css({ minHeight: 0, margin: 0, color: "var(--destructive)" }),
  /** Google looks at this button before it lets our app in: https://developers.google.com/identity/branding-guidelines */
  google: css({
    display: "flex",
    alignItems: "center",
    gap: "10px",
    height: "40px",
    padding: "0 12px",
    border: "1px solid light-dark(#747775, #8e918f)",
    borderRadius: "20px",
    background: "light-dark(#fff, #131314)",
    color: "light-dark(#1f1f1f, #e3e3e3)",
    fontFamily: '"Google Sans", var(--font-sans)',
    fontSize: "14px",
    fontWeight: 500,
    lineHeight: "20px",
    letterSpacing: 0,
    textDecoration: "none",
    whiteSpace: "nowrap",
  }),

  details: css({
    display: "grid",
    justifyItems: "start",
    gap: "1.1em",
    paddingBottom: "1.4em",
    color: "var(--secondary-foreground)",
  }),
  who: css({ display: "flex", flexWrap: "wrap", gap: "0.4em" }),
  question: css({ marginBottom: "0.6em" }),
  boopler: css({
    ...choice.around,
    ...choice.plate,
    display: "flex",
    alignItems: "center",
    gap: "0.6em",
    padding: "0.45em 0.95em 0.5em 0.7em",
    borderRadius: "2em",
    color: "var(--muted-foreground)",
  }),
  onlyRead: css({
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "1em",
    width: "100%",
    cursor: "pointer",
  }),
  can: css({
    maxWidth: "44em",
    color: "var(--muted-foreground)",
    "& > summary": { width: "max-content", cursor: "pointer" },
    "& > summary:hover": { color: "var(--foreground)" },
    "& li": { marginTop: "0.4em", maxWidth: "34em" },
  }),
  /** For whoever knows the maker, and not where its app has the code. */
  find: css({
    "& > summary": { width: "max-content", cursor: "pointer" },
    "& > summary:hover": { color: "var(--foreground)" },
    "& dl": { margin: "0.2em 0 0.4em" },
    "& dt": { marginTop: "0.8em", color: "var(--foreground)" },
    "& dd": { margin: "0.1em 0 0", textWrap: "pretty" },
  }),
  end: css({ margin: "-0.4em 0 0 -0.4em" }),
  start: css({ margin: "-0.6em 0 0 -0.4em" }),
};

/** Such as "February 3", with the year if it's another one. It never breaks into two lines. */
function dayName(at: string, { htmlLang }: Texts) {
  let date = new Date(at);
  let isThisYear = date.getFullYear() === new Date().getFullYear();
  return date
    .toLocaleDateString(htmlLang, {
      day: "numeric",
      month: "long",
      ...(isThisYear ? {} : { year: "numeric" }),
    })
    .replaceAll(" ", "\u00A0");
}

/** What a device is, or what's in it, such as "8 lamps, 2 sensors". Nothing if its name says that already. */
function kindsLine({ isOn, items, kinds, name }: Connection, { htmlLang, links }: Texts) {
  if (!kinds) return "";
  // For Shelly, the list says the rest.
  if (!isOn || !kinds.length) return items ? "" : isOn ? links.knowsNothing : links.mayNotUse;
  let line = [...Map.groupBy(kinds, (kind) => kind)]
    // On a small phone, a number stays with its word.
    .map(([kind, all]) => links.kinds[kind](all.length).replace(/^(\d+) /, "$1\u00A0"))
    // Only a German noun has a capital in the middle of a line.
    .map((kind, at) =>
      at && htmlLang === "en"
        ? kind.replace(/^[A-Z](?=[a-z])/, (letter) => letter.toLowerCase())
        : kind,
    )
    .join(", ");
  return line.toLowerCase() === name.toLowerCase() ? "" : line;
}

/** They only tell something, so nobody expects more from them. */
const tells: DeviceKind[] = ["sensor", "smoke alarm"];

/** Whoever switches something on makes the program ask there again. */
function tryAgain({ id }: Connection) {
  void act({ do: "change-connection", id, isOn: true });
}

/** Green means that it works. While somebody is still at it, the switch is peach, and gray if it doesn't work right now. */
const switchOn = (color: "connecting" | "muted-foreground" | false | null) =>
  color ? { "--switch-on": `var(--${color})` } : undefined;

/** What he can use: the home, the day, and anything else that speaks MCP. */
export function Links(handle: Handle<{ isOpen: boolean }>) {
  /** The row in which somebody connects something on this page. */
  let asked: Connectable | undefined;
  /** Whether the program is at it already. Once it has nothing more to say about it, it's done. */
  let hasBegun = false;
  /** Somebody types in another address, because the last one didn't work. */
  let isRetyping = false;
  /** The row that shows what's set for it. */
  let shown: string | undefined;
  /** What somebody wants to disconnect, although it makes him forget. The page asks first. */
  let leaving: string | undefined;
  let wasOpened: string | undefined;
  /** Why the camera doesn't help, so people only get the field. */
  let noCamera: NoCamera | undefined;
  /** The numbers that somebody has typed in. If one is wrong, they don't have to start over. */
  let typed = "";
  /** The devices that were there before somebody added one. */
  let had = new Set<string>();
  /** The one that somebody has just added. Only few have a good name, so it's ready to be typed over. */
  let added: string | undefined;

  const state = () => pageOf(handle).state;
  const words = () => pageOf(handle).text.links;

  handle.queueTask(() => {
    let { signal } = handle;
    window.addEventListener("focus", lookAgain, { signal });
    document.addEventListener("visibilitychange", closeCamera, { signal });
  });

  /** Nobody leaves with the camera on, not for another part of the window, and not for another tab. */
  function closeCamera() {
    let isSeen = handle.props.isOpen && !document.hidden;
    if (!isSeen && asked === device && state().connecting?.step === "code") stop();
  }

  /** What didn't work may work now, because somebody comes back from the settings where they let him in. */
  function lookAgain() {
    let { connecting, connections } = state();
    if (isOnMac(connecting?.what) && connecting?.step === "failed") connect(connecting.what);
    for (let one of connections) if (one.isOn && one.status !== "ready") tryAgain(one);
  }

  /** Two pages can be open, such as the window and a browser. Both show how far it is. */
  const busy = () => state().connecting?.what ?? asked;

  function connect(what: Connectable, address?: string) {
    asked = what;
    hasBegun = isRetyping = false;
    noCamera = undefined;
    had = new Set(state().connections.map(({ id }) => id));
    if (what !== anything)
      void act({ do: "connect", service: what, ...(address ? { address } : {}) });
    else if (address) void act({ do: "connect", address });
    void handle.update();
  }

  function stop() {
    asked = undefined;
    hasBegun = isRetyping = false;
    typed = "";
    void act({ do: "stop-connecting" });
    void handle.update();
  }

  /**
   * What people have to know before they say yes at a service. Its page only opens once they click. Google wants a click of its own
   * for that yes, and Sonos's page is in English.
   */
  function beforeSignIn() {
    let what = state().connecting?.what;
    return what && what in words().before
      ? words().before[what as keyof Texts["links"]["before"]]
      : undefined;
  }

  /** Google's data may not train an AI. Some do that until people switch it off: "Training" in `GOOGLE.md` in `shared/connections`. */
  function noTraining() {
    let { ai, mayTrain } = state().runsOn;
    let { links, runsOn } = pageOf(handle).text;
    return (
      mayTrain && (
        <Fragment>
          {" "}
          {links.trains[ai as keyof typeof links.trains]}{" "}
          {trainingPages[ai] && (
            <a href={trainingPages[ai]} target="_blank" rel="noreferrer">
              {runsOn.switchOff}
            </a>
          )}
        </Fragment>
      )
    );
  }

  /** The sign-in is a page of the service, so it opens in the browser of the person. */
  function openSignIn() {
    let { connecting } = state();
    let url = connecting?.step === "sign-in" ? connecting.url : undefined;
    if (!url || url === wasOpened || !asked || asked !== connecting?.what) return;
    if (beforeSignIn()) return;
    wasOpened = url;
    handle.queueTask(() => void window.open(url, "_blank", "noopener"));
  }

  function addressForm(what: Connectable) {
    let isHome = what === "home-assistant";
    return (
      <form
        key="address"
        mix={[
          keyForm.form,
          styles.address,
          on("submit", (event) => {
            event.preventDefault();
            connect(what, String(new FormData(event.currentTarget).get("address")).trim());
          }),
        ]}
      >
        <label mix={keyForm.label}>
          <span>{isHome ? words().homeAddress : words().address}</span>
          <input
            type="text"
            name="address"
            inputMode="url"
            autoComplete="off"
            autoCapitalize="none"
            spellcheck={false}
            required
            placeholder={isHome ? "homeassistant.local:8123" : "https://…"}
            mix={[input(), ref((node: HTMLInputElement) => node.focus())]}
          />
        </label>
        <button type="submit" mix={button()}>
          {words().connect}
        </button>
        <p mix={keyForm.line}>
          {words().trust}{" "}
          <button type="button" mix={[button({ variant: "link" }), on("click", stop)]}>
            {words().stop}
          </button>
        </p>
      </form>
    );
  }

  /** The camera is only on in the window where somebody has clicked, and only as long as they see this. */
  function codeForm() {
    let hasCamera = asked === device && handle.props.isOpen && !noCamera;
    return (
      <form
        key="code"
        mix={[
          keyForm.form,
          styles.address,
          on("submit", (event) => {
            event.preventDefault();
            typed = String(new FormData(event.currentTarget).get("code")).trim();
            connect(device, typed);
          }),
          ref(comesIntoView),
        ]}
      >
        {hasCamera && (
          <div key="camera" mix={styles.sees}>
            <Camera
              onTrouble={(why) => {
                noCamera = why;
                void handle.update();
              }}
            />
            <p>{words().holdCode}</p>
          </div>
        )}
        {noCamera === "refused" && (
          <p key="no-camera" mix={styles.sees}>
            {words().noCamera}
          </p>
        )}
        <label key="code" mix={keyForm.label}>
          <span>{hasCamera ? words().orTypeCode : words().typeCode}</span>
          <input
            type="text"
            name="code"
            inputMode="numeric"
            autoComplete="off"
            spellcheck={false}
            required
            placeholder="0000-000-0000"
            defaultValue={typed}
            mix={[input(), ref((node: HTMLInputElement) => node.focus({ preventScroll: true }))]}
          />
        </label>
        <button type="submit" mix={button()}>
          {words().add}
        </button>
        <p mix={keyForm.line}>{words().whereCode}</p>
        <details
          mix={[
            keyForm.line,
            styles.find,
            on<HTMLDetailsElement, "toggle">("toggle", ({ currentTarget }) => {
              if (currentTarget.open) intoView(currentTarget);
            }),
          ]}
        >
          <summary>{words().findCode}</summary>
          <dl>
            {words().codes.map(({ maker, where }) => (
              <Fragment key={maker}>
                <dt>{maker}</dt>
                <dd>{where}</dd>
              </Fragment>
            ))}
          </dl>
        </details>
        <div mix={styles.last}>
          <p mix={keyForm.line}>{words().aiHears}</p>
          <button type="button" mix={[button({ variant: "link" }), on("click", stop)]}>
            {words().stop}
          </button>
        </div>
      </form>
    );
  }

  /** Why it didn't work. Where people can do something about it, it says what. */
  function failure(what: Connectable, why: ConnectingFailure) {
    if (isOnMac(what) && why === "refused") return macHelp(what);
    // Nobody has typed in an address here, so none can be wrong.
    let isFixed = what !== anything && what !== "home-assistant";
    if (isFixed && (why === "not-found" || why === "not-mcp")) return words().unreachable;
    if (what !== "home-assistant" || why !== "not-mcp") return words().failed[why];
    return (
      <Fragment>
        {words().homeHelp}{" "}
        <a href={homeGuide} target="_blank" rel="noreferrer">
          {words().guide}
        </a>
      </Fragment>
    );
  }

  /** A Mac only asks once. After a no, people have to go into its settings. */
  function macHelp(what: keyof typeof onMac) {
    return (
      <Fragment>
        {words().macHelp[what]} <a href={onMac[what]}>{words().openSettings}</a>
      </Fragment>
    );
  }

  /** How far it is, below the row of the service. */
  function progress(what: Connectable) {
    let { connecting } = state();
    if (busy() !== what) return null;
    if (!connecting) return what === anything ? addressForm(what) : null;
    if (connecting.step === "address" || isRetyping) return addressForm(what);
    if (connecting.step === "code") return codeForm();
    if (connecting.step === "failed") {
      let isOver = connecting.why === "withdrawn";
      return (
        <div key="failed" mix={[styles.step, ref(comesIntoView)]}>
          <p data-long="" mix={styles.says}>
            {failure(what, connecting.why)}
          </p>
          <button
            type="button"
            mix={[button(isOver ? {} : { variant: "link" }), on("click", stop)]}
          >
            {isOver ? words().fine : words().stop}
          </button>
          {!isOver && (
            <button
              type="button"
              mix={[
                button(),
                on("click", () => {
                  if (what !== anything) return connect(what);
                  isRetyping = true;
                  void handle.update();
                }),
              ]}
            >
              {words().again}
            </button>
          )}
        </div>
      );
    }
    if (connecting.step === "choose")
      return (
        <fieldset key="choose" mix={[styles.step, ref(comesIntoView)]}>
          <legend mix={styles.question}>{words().whichTv}</legend>
          <button type="button" mix={[button({ variant: "link" }), on("click", stop)]}>
            {words().stop}
          </button>
          {connecting.from.map(({ id, name }) => (
            <button key={id} type="button" mix={[button(), on("click", () => connect(what, id))]}>
              {name}
            </button>
          ))}
        </fieldset>
      );
    let isSignIn = connecting.step === "sign-in";
    let before = beforeSignIn();
    let isAtGoogle = isGoogle(what);
    let { runsOn } = state();
    return (
      <div key="step" mix={styles.step}>
        {/* Each step has a text of its own, and all of it comes into view. The button stays, so nobody loses it. */}
        <p
          key={connecting.step}
          data-long={isSignIn ? "" : undefined}
          mix={[styles.says, ref(comesIntoView)]}
        >
          {connecting.step === "sign-in"
            ? [!isAtGoogle && words().signIn(connecting.to), before].filter(Boolean).join(" ")
            : connecting.step === "permission"
              ? what === "messages"
                ? `${words().permissionTwice} ${words().smsHelp}`
                : what === tv
                  ? words().tvAsks
                  : words().permission
              : words().looking}
          {isSignIn && isAtGoogle && noTraining()}
        </p>
        <button type="button" mix={[button({ variant: "link" }), on("click", stop)]}>
          {words().stop}
        </button>
        {isSignIn && isAtGoogle && doesntTrain(runsOn, pageOf(handle).text)}
        {connecting.step === "sign-in" && !(isAtGoogle && runsOn.mayTrain) && (
          <a
            href={connecting.url}
            target="_blank"
            rel="noreferrer"
            mix={isAtGoogle ? styles.google : button()}
          >
            {isAtGoogle && <img src={picturesOf(handle).google} alt="" width={20} height={20} />}
            {isAtGoogle ? words().google : words().open}
          </a>
        )}
      </div>
    );
  }

  /** Why he can't use it right now, and what people can do about it. */
  function trouble(connection: Linked) {
    let { address, forgetsAt, id, isElsewhere, isWithdrawn, service, status } = connection;
    let { text } = pageOf(handle);
    let isOut = status === "signed-out";
    let isSignedOut = isOut && !isOnMac(service);
    return (
      <div key="trouble" mix={styles.step}>
        <p data-long={isOut && !isSignedOut ? "" : undefined} mix={[styles.says, styles.trouble]}>
          {isWithdrawn
            ? words().withdrawn
            : isSignedOut
              ? words().signedOut
              : isOut && isOnMac(service)
                ? macHelp(service)
                : isElsewhere
                  ? words().elsewhere
                  : words().unreachable}
        </p>
        {forgetsAt && (
          <p data-long="" mix={styles.says}>
            {words().forgetsOn(dayName(forgetsAt, text))}
          </p>
        )}
        <button
          type="button"
          mix={[
            button({ variant: "link" }),
            on("click", () => {
              if (isWithdrawn) return void act({ do: "disconnect", id });
              if (isSignedOut || isElsewhere) return connect(service ?? anything, address);
              tryAgain(connection);
            }),
          ]}
        >
          {isWithdrawn
            ? words().disconnect
            : isSignedOut
              ? words().signInAgain
              : isElsewhere
                ? words().atHome
                : words().again}
        </button>
      </div>
    );
  }

  function leave(id: string | undefined) {
    leaving = id;
    void handle.update();
  }

  /** What people have to know before they disconnect it, if there's something. */
  function beforeLeaving({ forgets }: Linked) {
    let { text } = pageOf(handle);
    let { booplers } = state();
    let [first, ...others] = Object.entries(forgets);
    if (!first) return undefined;
    let [id, since] = first;
    // A Boopler that's gone by now can have used it, too.
    let isTheOnlyOne = others.length === 0 && booplers.length === 1 && booplers[0]!.id === id;
    return isTheOnlyOne ? words().forgets(dayName(since, text)) : words().allForget;
  }

  /** Who may use it, and what for. */
  function details(connection: Linked) {
    let { allowed, can, id, isOn, items, kinds, locked, mayOnlyRead, mayOpenDoors } = connection;
    let { name: called, service } = connection;
    let { text } = pageOf(handle);
    let { booplers, settings } = state();
    let isCareful = settings.howCareful === "careful";
    let warning = beforeLeaving(connection);
    let may = (boopler: Boopler) => !allowed || allowed.includes(boopler.id);
    let change = (
      changes: Pick<
        Extract<ConnectionAction, { do: "change-connection" }>,
        "allowed" | "isOn" | "mayOnlyRead" | "mayOpenDoors" | "name"
      >,
    ) => void act({ do: "change-connection", id, ...changes });
    // Whoever doesn't let him use a device has nothing more to set for it.
    let isUsed = !kinds || isOn;
    let isDevice = kinds && !items;
    let hasDoor = items?.some((one) => one.kind === "opener");
    let isDoorOff = items?.some((one) => one.kind === "opener" && one.isDelicate && !one.isUsed);
    // For a blind alone, the switch below says the same as "He may only look".
    let isBlind = kinds?.every((kind) => kind === "blinds" || tells.includes(kind));

    return (
      <div key="details" mix={styles.details}>
        {items && isUsed && (
          <Fragment key="items">
            <p>{words().lightsUp}</p>
            {/* Whoever allows one has to read this before. It stays, so that the list doesn't jump under the mouse. */}
            {items.some(({ kind }) => kind === "plug" || kind === "switch") && (
              <p>{isCareful ? words().offAtFirst : words().plugsOn}</p>
            )}
            {items.some(({ kind }) => kind === "blinds") && (
              <p>{isCareful ? words().blindsOff : words().blindsNote}</p>
            )}
            <Items id={id} isOpen={handle.props.isOpen} items={items} />
            {isCareful
              ? isDoorOff && <p>{words().doorsOff}</p>
              : hasDoor && <p>{words().doorsNote}</p>}
            {locked ? <p>{words().locked(locked)}</p> : null}
            {service && busy() === service ? (
              <div key="step" mix={styles.sure}>
                {progress(service)}
              </div>
            ) : (
              <button
                key="new"
                type="button"
                mix={[
                  button({ variant: "link" }),
                  styles.start,
                  on("click", () => connect(service ?? anything)),
                ]}
              >
                {words().lookForNew}
              </button>
            )}
          </Fragment>
        )}
        {isDevice && (
          <label mix={styles.deviceName}>
            <span>{words().deviceName}</span>
            <input
              type="text"
              autoComplete="off"
              defaultValue={called}
              maxLength={limits.name}
              mix={[
                input(),
                on("change", (event) => change({ name: event.currentTarget.value })),
                ref((node: HTMLInputElement) => {
                  if (added !== id) return;
                  added = undefined;
                  node.focus({ preventScroll: true });
                  node.select();
                  comesIntoView(node);
                }),
              ]}
            />
          </label>
        )}
        {isDevice && (
          <label mix={styles.onlyRead}>
            <span>{words().mayUse}</span>
            <input
              type="checkbox"
              checked={isOn}
              mix={[switchControl({ size: "sm" }), on("change", () => change({ isOn: !isOn }))]}
            />
          </label>
        )}
        {isUsed && booplers.length > 1 && (
          <fieldset mix={styles.who}>
            <legend mix={styles.question}>{words().who}</legend>
            {booplers.map((boopler) => (
              <label key={boopler.id} mix={styles.boopler}>
                <input
                  type="checkbox"
                  checked={may(boopler)}
                  mix={[
                    choice.input,
                    on("change", () => {
                      let next = booplers.filter((one) => (one === boopler ? !may(one) : may(one)));
                      change({
                        allowed: next.length === booplers.length ? null : next.map((one) => one.id),
                      });
                    }),
                  ]}
                />
                <i mix={mini({ color: boopler.color, isLit: may(boopler) })} />
                {nameOf(boopler, text)}
              </label>
            ))}
          </fieldset>
        )}
        {/* Without anything to look up, this would only switch it off. */}
        {isUsed &&
          (mayOnlyRead || !isBlind) &&
          can.some(({ mayChange }) => mayChange) &&
          can.some(({ mayChange }) => !mayChange) && (
            <label mix={styles.onlyRead}>
              <span>
                {items ? words().mayOnlyLookAll : kinds ? words().mayOnlyLook : words().onlyRead}
              </span>
              <input
                type="checkbox"
                checked={mayOnlyRead}
                mix={[
                  switchControl({ size: "sm" }),
                  on("change", () => change({ mayOnlyRead: !mayOnlyRead })),
                ]}
              />
            </label>
          )}
        {service === "messages" && <p mix={styles.says}>{words().smsHelp}</p>}
        {mayOpenDoors !== undefined && isUsed && !mayOnlyRead && (
          <>
            <label mix={styles.onlyRead}>
              <span>{kinds ? words().mayMove : words().mayOpenDoors}</span>
              <input
                type="checkbox"
                checked={mayOpenDoors}
                mix={[
                  switchControl({ size: "sm" }),
                  on("change", () => change({ mayOpenDoors: !mayOpenDoors })),
                ]}
              />
            </label>
            {/* It stays, so that nothing jumps under the mouse. */}
            <p mix={styles.says}>
              {kinds
                ? isCareful
                  ? words().blindsOff
                  : words().blindsNote
                : isCareful
                  ? words().doorHelp
                  : words().doorNote}
            </p>
          </>
        )}
        {service === tv && isUsed && !mayOnlyRead && <p>{words().tvOn}</p>}
        {isCareful &&
          kinds &&
          isUsed &&
          !mayOnlyRead &&
          can.some(({ name }) => name === "start") && <p>{words().asksFirst}</p>}
        {isUsed &&
          kinds?.some((kind) => !tells.includes(kind)) &&
          !can.some(({ mayChange }) => mayChange) && <p>{words().onlyLooks}</p>}
        {!kinds && can.length > 0 && (
          <details mix={styles.can}>
            <summary>{words().can(can.length)}</summary>
            <ul>
              {can.map(({ does, name }) => (
                <li key={name}>{does || name}</li>
              ))}
            </ul>
          </details>
        )}
        {warning && leaving === id ? (
          <div key="sure" mix={styles.sure}>
            <p data-long="" mix={styles.says}>
              {warning}
            </p>
            <button
              type="button"
              mix={[
                button({ variant: "link" }),
                ref((node: HTMLButtonElement) => node.focus()),
                on("click", () => leave(undefined)),
              ]}
            >
              {words().keep}
            </button>
            <button
              type="button"
              mix={[button(), on("click", () => void act({ do: "disconnect", id }))]}
            >
              {words().disconnect}
            </button>
          </div>
        ) : (
          <button
            key="leave"
            type="button"
            mix={[
              button({ variant: "link" }),
              styles.end,
              on("click", () => (warning ? leave(id) : void act({ do: "disconnect", id }))),
            ]}
          >
            {words().disconnect}
          </button>
        )}
      </div>
    );
  }

  /** Something that is connected. Its rings say which Booplers may use it, as long as that's not all of them. */
  function connected(name: string, connection: Linked) {
    let { booplers, runsOn } = state();
    let { allowed, forgetsAt, id, isOn, items, kinds, service, status } = connection;
    let line = kindsLine(connection, pageOf(handle).text);
    let isDevice = kinds && !items;
    let isShown = shown === id;
    // What he has to forget soon counts also while it's switched off.
    let hasTrouble = status !== "ready" && (isOn || forgetsAt !== undefined);
    // He gets nothing from Google until somebody has said that his AI doesn't train with it.
    let isWaiting = isGoogle(service) && isOn && status === "ready" && runsOn.mayTrain;
    // While somebody adds another device, that's below its own row.
    let step = service && !isDevice ? progress(service) : null;
    let mayUse = booplers.filter((one) => !allowed || allowed.includes(one.id));

    return (
      <li
        key={id}
        data-on={isOn && status === "ready" && !isWaiting ? "" : undefined}
        mix={rows.item}
      >
        <div
          style={switchOn(hasTrouble || isWaiting ? "muted-foreground" : step && "connecting")}
          mix={rows.row}
        >
          <button
            type="button"
            aria-expanded={isShown}
            mix={[
              styles.name,
              ...(isDevice ? [styles.whole] : []),
              on("click", () => {
                shown = isShown ? undefined : id;
                leave(undefined);
              }),
            ]}
          >
            <b mix={rows.name}>
              {name}
              {line && <small mix={rows.line}>{line}</small>}
            </b>
            <MoreIcon />
          </button>
          <span aria-hidden="true" mix={styles.allowed}>
            {mayUse.map((one) => (
              <i key={one.id} mix={mini({ color: one.color, size: "0.8em" })} />
            ))}
          </span>
          {/* Right beside "Coffee machine", it would look as if it turned the coffee machine on. So for a device, it's in the details. */}
          {!isDevice && (
            <input
              type="checkbox"
              aria-label={name}
              checked={isOn}
              mix={[
                switchControl(),
                on("change", () => void act({ do: "change-connection", id, isOn: !isOn })),
              ]}
            />
          )}
        </div>
        {hasTrouble && trouble(connection)}
        {isWaiting && (
          <div key="training" mix={styles.step}>
            <p data-long="" mix={[styles.says, styles.trouble]}>
              {noTraining()}
            </p>
            {doesntTrain(runsOn, pageOf(handle).text)}
          </div>
        )}
        {isShown && details(connection)}
        {/* The button for new ones is in the details, and so is what comes of it. */}
        {!(isShown && items && isOn) && step}
      </li>
    );
  }

  const connectionOf = (service: Service) =>
    state().connections.find((one) => one.service === service);

  /** What this computer can't do isn't there, and neither is what a service doesn't offer any more, once somebody has read that. */
  function all(services: Service[]) {
    let { available, waiting } = state();
    return services
      .filter(
        (one) =>
          available.includes(one) ||
          waiting.includes(one) ||
          connectionOf(one) !== undefined ||
          busy() === one,
      )
      .map(row);
  }

  function row(service: Service) {
    let called = words().names[service];
    let connection = connectionOf(service);
    if (connection) return connected(called, connection);
    if (state().waiting.includes(service))
      return (
        <li key={service} mix={rows.item}>
          <div mix={rows.row}>
            <b mix={rows.name}>{called}</b>
            <small>{pageOf(handle).text.notYet}</small>
          </div>
        </li>
      );
    let step = progress(service);
    // Before somebody connects it. After that, the next step is all that counts.
    let said = step ? undefined : words().knows[service as keyof Texts["links"]["knows"]];
    let knows = said && `${handle.id}-${service}`;
    // One switch for everything: on means that he may use it, and the first time that somebody signs in.
    return (
      <li key={service} data-free="" mix={rows.item}>
        <label
          style={switchOn(step && "connecting")}
          mix={[rows.row, styles.free, ...(knows ? [styles.knows] : [])]}
        >
          <b mix={rows.name}>
            {called}
            {knows && (
              <small id={knows} mix={rows.line}>
                {said}
              </small>
            )}
          </b>
          <input
            type="checkbox"
            aria-label={called}
            aria-describedby={knows}
            checked={busy() === service}
            mix={[
              switchControl(),
              on("change", () => (busy() === service ? stop() : connect(service))),
            ]}
          />
        </label>
        {step}
      </li>
    );
  }

  /** For something that has no row yet. */
  function adding(
    what: typeof anything | typeof device | typeof tv,
    called: string,
    knows?: string,
  ) {
    let isMine = busy() === what;
    return (
      <li key={what} data-free="" mix={rows.item}>
        <button
          type="button"
          aria-expanded={isMine}
          mix={[
            rows.row,
            styles.anything,
            ...(knows && !isMine ? [styles.knows] : []),
            on("click", () => {
              if (busy()) stop();
              if (isMine) return;
              if (what !== anything) return connect(what);
              asked = what;
              void handle.update();
            }),
          ]}
        >
          <b mix={rows.name}>
            {called}
            {knows && !isMine && <small mix={rows.line}>{knows}</small>}
          </b>
          <PlusIcon />
        </button>
        {progress(what)}
      </li>
    );
  }

  return () => {
    let { text } = pageOf(handle);
    let { available, connecting, connections } = state();
    let devices = connections.filter(({ items, kinds }) => kinds && !items);
    if (connecting) hasBegun ||= connecting.what === asked;
    else if (hasBegun) {
      if (asked === device || asked === tv) {
        added = devices.find(({ id }) => !had.has(id))?.id;
        shown = added ?? shown;
        typed = "";
      }
      // Right after he has found them, people want to see which ones, and give them names.
      if (asked === shelly) shown = connectionOf(shelly)?.id ?? shown;
      asked = undefined;
      hasBegun = isRetyping = false;
    }
    openSignIn();
    if (!handle.props.isOpen) handle.queueTask(closeCamera);
    let others = connections.filter(({ service }) => !service);

    return (
      <section aria-label={text.menu.connections} mix={[view(handle.props.isOpen), sheet, columns]}>
        <div>
          <h1 mix={heading}>{words().home}</h1>
          <ul mix={rows.list}>
            {all(home)}
            {devices.map((one) => connected(one.name, one))}
            {available.includes(device) && adding(device, words().addDevice, words().deviceKnows)}
            {available.includes(tv) && adding(tv, words().names[tv])}
          </ul>
        </div>
        <div>
          <h1 mix={heading}>{words().day}</h1>
          <ul mix={rows.list}>
            {others.map((one) => connected(one.name, one))}
            {all(day)}
            {adding(anything, words().anything)}
          </ul>
        </div>
      </section>
    );
  };
}
