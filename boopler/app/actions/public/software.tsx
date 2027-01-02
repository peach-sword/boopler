import { clientEntry, css, updateUrl, type Handle } from "remix/component";

import { texts } from "../../locales/texts.ts";
import type { Language, State, View } from "../../state.ts";
import { Adding } from "./adding.tsx";
import { Leaving } from "./leaving.tsx";
import { Links } from "./links.tsx";
import { act, listen } from "./live.ts";
import { narrow, upright } from "./looks.ts";
import type { Pictures } from "./picture-types.ts";
import { EmptyRoom, Room } from "./room.tsx";
import { RunsOn } from "./runs-on.tsx";
import { SaidList } from "./said.tsx";
import { Settings } from "./settings.tsx";
import { OpenEvent, Page } from "./shared.tsx";
import { Side } from "./side.tsx";

interface SoftwareProps {
  /** How everything is when the page loads. After that, it hears from the program itself. */
  first: State;
  view: View;
  language: Language;
  pictures: Pictures;
}

const styles = {
  window: css({
    position: "relative",
    display: "grid",
    gridTemplateColumns: "15.5em minmax(0, 1fr)",
    height: "100%",
    [narrow]: {
      gridTemplateRows: "auto minmax(0, 1fr)",
      gridTemplateColumns: "minmax(0, 1fr)",
    },
    // See `side.tsx`, where the last row comes from.
    [upright]: { gridTemplateRows: "auto minmax(0, 1fr) auto" },
  }),
  main: css({
    position: "relative",
    minWidth: 0,
    margin: "0.6em 0.6em 0.6em 0",
    borderRadius: "0.95em",
    background: "var(--background)",
    overflow: "clip",
    boxShadow: "0 0 0 1px light-dark(rgb(70 58 40 / 0.08), rgb(255 255 255 / 0.05))",
    [narrow]: { margin: "0 0.6em 0.6em", borderRadius: "1.2em" },
    [upright]: { gridRow: 2, marginBottom: 0 },
  }),
  gone: css({
    position: "absolute",
    bottom: "1.4em",
    left: "50%",
    padding: "0.7em 1.3em",
    translate: "-50%",
    borderRadius: "2em",
    background: "var(--primary)",
    color: "var(--primary-foreground)",
  }),
};

/** The whole window. It shows what the program says, and does nothing by itself. */
export const Software = clientEntry(
  import.meta.url,
  function Software(handle: Handle<SoftwareProps>) {
    let state = handle.props.first;
    let asked = handle.props.view;
    let view = asked;
    /** What was open last. If it was his room and somebody has removed him, his farewell is there. */
    let last = view;
    let isThere = true;

    handle.queueTask(() => {
      listen({
        signal: handle.signal,
        onChange(change) {
          state = { ...state, ...change };
          follow();
          void handle.update();
        },
        onConnection(isNow) {
          if (isThere === isNow) return;
          isThere = isNow;
          void handle.update();
        },
      });
    });

    /** What the document itself has to know. */
    function follow() {
      let root = document.documentElement;
      if (state.settings.theme) root.dataset.theme = state.settings.theme;
      else delete root.dataset.theme;
      root.lang = texts[languageNow()].htmlLang;
    }

    const languageNow = () => state.settings.language ?? handle.props.language;

    /** Only for the one that was removed here. Another page may show another one. */
    const farewell = () => state.leaving.find(({ id }) => id === last);

    function open(next: View) {
      // Whoever goes somewhere else in between doesn't want to add one any more, or doesn't want to press the one that's removed.
      if (state.adding) void act({ do: "stop-adding" });
      let leaving = farewell();
      if (leaving) void act({ do: "close-farewell", id: leaving.id });
      last = next;
      if (next === view) return;
      view = next;
      void handle.update();
      void updateUrl(`/${next}`, { history: "push" });
    }

    return () => {
      // The browser went back or forward.
      if (handle.props.view !== asked) last = view = asked = handle.props.view;

      let { adding, booplers } = state;
      let text = texts[languageNow()];
      // Somebody can have removed the one whose room was open.
      let opened = view.startsWith("b-") && !booplers.some(({ id }) => id === view) ? "" : view;
      let now = opened === "" ? (booplers[0]?.id ?? "") : opened;
      let leaving = farewell();
      if (!leaving) last = now;

      return (
        <Page state={state} text={text} pictures={handle.props.pictures}>
          <div mix={[styles.window, OpenEvent.on((event) => open(event.view))]}>
            <Side now={adding || leaving ? "" : now} />
            <main mix={styles.main}>
              {booplers.map((boopler) => (
                <Room key={boopler.id} boopler={boopler} isOpen={now === boopler.id} />
              ))}
              {booplers.length === 0 && <EmptyRoom key="empty" isOpen={now === ""} />}
              <SaidList key="said" isOpen={now === "said"} />
              <Links key="connections" isOpen={now === "connections"} />
              <RunsOn key="runs-on" isOpen={now === "runs-on"} />
              <Settings key="settings" language={languageNow()} isOpen={now === "settings"} />
              {leaving && !adding && <Leaving key={`leaving-${leaving.id}`} leaving={leaving} />}
              {adding && <Adding key="adding" adding={adding} />}
            </main>
            {!isThere && <output mix={styles.gone}>{text.gone}</output>}
          </div>
        </Page>
      );
    };
  },
);
