import { css, on, ref, type Handle, type RemixNode } from "remix/component";

import { button } from "#remixcn/ui/button.tsx";
import { arrives, narrow } from "./looks.ts";

const question = css({
  ...arrives,
  display: "flex",
  flexWrap: "wrap",
  alignItems: "center",
  justifyContent: "flex-end",
  gap: "0.7em 0.6em",
  width: "100%",
  color: "var(--foreground)",
  // On a phone, the two answers stay beside each other, below the question.
  "& > p": { flex: "1 1 14em", textWrap: "pretty", [narrow]: { flexBasis: "100%" } },
  "&[data-start]": {
    justifyContent: "flex-start",
    "& > p": { flex: "0 1 auto", marginRight: "0.4em", [narrow]: { flexBasis: "100%" } },
  },
  "&[data-long] > p": { flexBasis: "100%" },
});

export interface QuestionProps {
  /** Such as "Forget everything?" Without it, it's about what stands right above. */
  says?: string;
  /** The answer that changes nothing. It comes first, and has the focus. */
  keep: string;
  does: string;
  /** Says what exactly, if that's only clear from what's around it. */
  label?: string;
  /** The icon of what happens then. */
  icon?: RemixNode;
  /** Otherwise, something is gone afterwards. */
  isHarmless?: boolean;
  /** It begins where the texts do, and not at the end of the row. */
  atStart?: boolean;
  /** More than one short sentence. */
  isLong?: boolean;
  /** Whoever came with the keyboard has to find the way back. */
  onKeep(byKeyboard: boolean): void;
  onDo(byKeyboard: boolean): void;
}

/** Asks once more, right where somebody has clicked. */
export function Question(handle: Handle<QuestionProps>) {
  // In a low bar, or at the end of a list, the answers could be below the edge.
  const comesIntoView = ref((node: HTMLElement) => node.scrollIntoView({ block: "nearest" }));
  return () => {
    let { atStart, does, icon, isHarmless, isLong, keep, label, onDo, onKeep, says } = handle.props;
    return (
      <div
        data-start={atStart ? "" : undefined}
        data-long={isLong ? "" : undefined}
        mix={[question, comesIntoView]}
      >
        {says && <p>{says}</p>}
        <button
          type="button"
          mix={[
            button({ variant: "secondary" }),
            ref((node: HTMLButtonElement) => node.focus({ preventScroll: true })),
            on("click", (event) => onKeep(event.detail === 0)),
          ]}
        >
          {keep}
        </button>
        <button
          type="button"
          aria-label={label}
          mix={[
            button({ variant: isHarmless ? "default" : "destructive" }),
            on("click", (event) => onDo(event.detail === 0)),
          ]}
        >
          {icon}
          {does}
        </button>
      </div>
    );
  };
}
