import { attrs, css, ref, type Handle } from "remix/component";

import { act } from "./live.ts";

/** Somebody said no, here or in the settings of the computer. Or there's no camera, or another program has it. */
export type NoCamera = "refused" | "missing";

const everyMs = 300;
/** A code on a lamp is small, so every pixel counts. But only the middle goes to the program, where the corners are. The rest would take time. */
const asked = { width: 1_920, height: 1_080 };
const middle = { width: 1_280, height: 1_080 };

const styles = {
  place: css({
    position: "relative",
    overflow: "hidden",
    aspectRatio: "16 / 9",
    borderRadius: "0.9em",
    background: "#1b1a18",
  }),
  picture: css({
    display: "block",
    width: "100%",
    height: "100%",
    objectFit: "cover",
    opacity: 0,
    transition: "opacity 300ms ease",
    "&[data-on]": { opacity: 1 },
    // People move their hand as in front of a mirror.
    "&[data-mirror]": { scale: "-1 1" },
  }),
  corners: css({
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    fill: "none",
    stroke: "#fff",
    strokeWidth: 1.1,
    strokeLinecap: "round",
    strokeLinejoin: "round",
  }),
};

/**
 * What the camera sees while somebody holds the code of a device in front of it. The camera is on as long as this is on the page, and not a
 * moment longer. The program looks for the code in small pictures. Nobody keeps them, and none of them leaves this computer.
 */
export function Camera(handle: Handle<{ onTrouble(why: NoCamera): void }>) {
  let { signal } = handle;
  let isOn = false;
  let isMirror = true;

  async function look(video: HTMLVideoElement) {
    let stream = await navigator.mediaDevices.getUserMedia({
      // A tablet has one on its back, too. If the camera can't do it, the browser takes what comes closest.
      video: { ...asked, facingMode: "environment" },
    });
    const stop = () => stream.getTracks().forEach((track) => track.stop());
    // Somebody can change their mind while the browser still asks them.
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop);
    let [track] = stream.getVideoTracks();
    track?.addEventListener("ended", () => handle.props.onTrouble("missing"));
    isMirror = track?.getSettings().facingMode !== "environment";
    video.srcObject = stream;
    await video.play();
    isOn = true;
    void handle.update();

    let canvas = document.createElement("canvas");
    let pen = canvas.getContext("2d")!;
    while (!signal.aborted) {
      canvas.width = Math.min(middle.width, video.videoWidth);
      canvas.height = Math.min(middle.height, video.videoHeight);
      let [left, top] = [canvas.width - video.videoWidth, canvas.height - video.videoHeight];
      pen.drawImage(video, left / 2, top / 2);
      let [, picture] = canvas.toDataURL("image/jpeg", 0.8).split(",");
      if (picture) await act({ do: "show-code", picture });
      await new Promise((resolve) => setTimeout(resolve, everyMs));
    }
  }

  const begin = ref((video: HTMLVideoElement) => {
    look(video).catch((error: unknown) => {
      if (signal.aborted) return;
      let isRefused = error instanceof DOMException && error.name === "NotAllowedError";
      handle.props.onTrouble(isRefused ? "refused" : "missing");
    });
  });

  return () => (
    // The window only lets the page at the camera while this is there, see `window/main.ts`.
    <div data-camera="" mix={styles.place}>
      <video
        muted
        playsInline
        aria-hidden="true"
        mix={[
          styles.picture,
          attrs({ "data-on": isOn ? "" : undefined, "data-mirror": isMirror ? "" : undefined }),
          begin,
        ]}
      />
      <svg viewBox="0 0 160 90" aria-hidden="true" mix={styles.corners}>
        <path d="M56 22v-5a4 4 0 0 1 4-4h5M95 13h5a4 4 0 0 1 4 4v5M104 68v5a4 4 0 0 1-4 4h-5M65 77h-5a4 4 0 0 1-4-4v-5" />
      </svg>
    </div>
  );
}
