import { createRoot } from "remix/component";

import { languages, type Language } from "../../app/state.ts";
import { reachPhone } from "../bridge.ts";
import { texts } from "../locales/texts.ts";
import { openPhoneProgram } from "../program.ts";
import type { PhoneState } from "../state.ts";
import { App } from "./app.tsx";
import { getPictures } from "./pictures.ts";

declare global {
  interface Window {
    /** The native app around this page, if there is one. */
    ReactNativeWebView?: { postMessage(text: string): void };
  }
}

const language: Language =
  navigator.languages
    .map((one) => languages.find((ours) => one.startsWith(ours)))
    .find((one) => one !== undefined) ?? "en";
document.documentElement.lang = texts[language].htmlLang;

const { ReactNativeWebView: native } = window;
const around = reachPhone(
  native?.postMessage.bind(native) ?? ((text) => window.parent.postMessage(text, "*")),
);
window.addEventListener("message", ({ data, source }) => {
  // Nobody else is around it, and the native app has no window.
  if (typeof data === "string" && (source === window.parent || source === null)) around.hear(data);
});
const phone = await around.phone();

let watcher: (state: PhoneState) => void = () => undefined;
const program = await openPhoneProgram(
  { ...phone, nameOf: (room) => texts[language].rooms[room] },
  (state) => watcher(state),
);

createRoot(document.body).render(
  <App
    language={language}
    pictures={getPictures()}
    watch={(next) => {
      watcher = next;
      return program.state();
    }}
    act={(action) => void program.act(action)}
    paste={phone.paste}
    open={phone.open}
  />,
);
