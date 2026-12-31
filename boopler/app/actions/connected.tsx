import { css, type Handle } from "remix/component";

import type { Texts } from "../locales/en.ts";
import { Light } from "./public/light.tsx";
import { large } from "./public/looks.ts";

const styles = {
  page: css({
    "--puck": "min(15em, 30vh)",
    display: "grid",
    alignContent: "center",
    justifyItems: "center",
    gap: "0.6em",
    height: "100%",
    padding: "2em",
    textAlign: "center",
  }),
  him: css({
    position: "relative",
    width: "var(--puck)",
    height: "var(--puck)",
    marginBottom: "calc(var(--puck) * 0.5)",
  }),
  title: css({ fontSize: "2.6em", ...large, lineHeight: "inherit", letterSpacing: "-0.045em" }),
  line: css({ color: "var(--secondary-foreground)", fontSize: "1.15em" }),
};

/** The page that a browser comes back to after the sign-in at a service. A small one, because the software is still open somewhere else. */
export function Connected(handle: Handle<{ isDone: boolean; words: Texts["links"] }>) {
  return () => {
    let { isDone, words } = handle.props;
    return (
      <main data-light={isDone ? "listening" : undefined} mix={styles.page}>
        <div mix={styles.him}>
          <Light />
        </div>
        <h1 mix={styles.title}>{isDone ? words.done : words.notDone}</h1>
        <p mix={styles.line}>{isDone ? words.doneLine : words.notDoneLine}</p>
      </main>
    );
  };
}
