import { css, Fragment, on, type Handle } from "remix/component";

import { button } from "#remixcn/ui/button.tsx";
import { radio, radioGroup } from "#remixcn/ui/radio-group.tsx";
import { routes } from "../../routes.ts";
import { ownVoice, voices, type Voices as VoicesState } from "../../state.ts";
import { PlayIcon, StopIcon } from "./icons.tsx";
import { act } from "./live.ts";
import { arrives, rows } from "./looks.ts";
import { TrayOpener } from "./plate.tsx";
import { pageOf } from "./shared.tsx";

const styles = {
  all: css({ ...arrives, padding: "0.3em 0 0.95em" }),
  one: css({
    display: "flex",
    alignItems: "center",
    gap: "0.9em",
    "& > label": {
      flex: "1 1 0",
      minWidth: 0,
      display: "flex",
      alignItems: "center",
      gap: "0.9em",
      padding: "0.55em 0",
      cursor: "pointer",
    },
    "& b": { color: "var(--foreground)", overflowWrap: "anywhere" },
  }),
  about: css({ marginTop: "0.6em", color: "var(--muted-foreground)", fontSize: "0.96em" }),
  wrong: css({ color: "var(--destructive)", "&:empty": { display: "none" } }),
};

const nameOf = (voice: string) => voice.charAt(0).toUpperCase() + voice.slice(1);

/** What he sounds like with the AI that he runs on. It's a row below the plate of his AI, and opens a list. */
export function Voices(handle: Handle<VoicesState>) {
  let isOpen = false;
  let isWrong = false;
  /** Which one sounds right now, and how to end that. */
  let playing: { voice: string; stop: () => void } | undefined;

  function show() {
    if (!handle.signal.aborted) void handle.update();
  }
  function stop() {
    playing?.stop();
    playing = undefined;
  }
  handle.signal.addEventListener("abort", stop);

  async function play(voice: string) {
    stop();
    isWrong = false;
    // Browsers only let it sound if it's made right at the click.
    let context = new AudioContext();
    let mine = (playing = { voice, stop: () => void context.close().catch(() => undefined) });
    show();
    let language = document.documentElement.lang.slice(0, 2);
    let isOver = () => playing !== mine;
    try {
      let answer = await fetch(routes.voice.href({ of: handle.props.of, name: voice, language }));
      if (!answer.ok) throw new Error("no sound");
      let sound = await context.decodeAudioData(await answer.arrayBuffer());
      if (isOver()) return;
      let source = new AudioBufferSourceNode(context, { buffer: sound });
      source.connect(context.destination);
      source.addEventListener("ended", () => {
        if (isOver()) return;
        stop();
        show();
      });
      source.start();
    } catch {
      if (isOver()) return;
      stop();
      isWrong = true;
      show();
    }
  }

  async function choose(voice: string) {
    isWrong = !(await act({ do: "choose-voice", of: handle.props.of, voice })).ok;
    show();
  }

  return () => {
    let { chosen, of, own } = handle.props;
    let words = pageOf(handle).text.runsOn.voices;
    let about: Record<string, string> = words.about;
    let all: string[] = [...(own ? [ownVoice] : []), ...voices[of]];
    const called = (voice: string) => nameOf(voice === ownVoice && own ? own : voice);
    return (
      <Fragment>
        <TrayOpener
          key="opener"
          isOpen={isOpen}
          onToggle={() => {
            isOpen = !isOpen;
            if (!isOpen) stop();
            show();
          }}
        >
          {words.his(called(chosen))}
        </TrayOpener>
        {isOpen && (
          <li key="all" mix={styles.all}>
            <div
              aria-label={words.title}
              mix={[
                radioGroup({ value: chosen }),
                on("change", (event) => void choose((event.target as HTMLInputElement).value)),
              ]}
            >
              {all.map((voice) => {
                let isPlaying = playing?.voice === voice;
                let name = called(voice);
                return (
                  <div key={voice} mix={styles.one}>
                    <label>
                      <input
                        type="radio"
                        name="voice"
                        value={voice}
                        checked={voice === chosen}
                        mix={radio()}
                      />
                      <b mix={rows.name}>
                        {name}
                        <small mix={rows.line}>{about[voice]}</small>
                      </b>
                    </label>
                    <button
                      type="button"
                      aria-label={isPlaying ? words.stop(name) : words.play(name)}
                      mix={[
                        button({ variant: "secondary", size: "icon" }),
                        on("click", () => {
                          if (!isPlaying) return void play(voice);
                          stop();
                          show();
                        }),
                      ]}
                    >
                      {isPlaying ? <StopIcon /> : <PlayIcon />}
                    </button>
                  </div>
                );
              })}
            </div>
            <p role="alert" mix={styles.wrong}>
              {isWrong && words.wrong}
            </p>
            <p mix={styles.about}>{words.line}</p>
          </li>
        )}
      </Fragment>
    );
  };
}
