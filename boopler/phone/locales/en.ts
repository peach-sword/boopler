import { en as software } from "../../app/locales/en.ts";
import type { PressProblem } from "../state.ts";

/** All texts of the app. The German ones have the same shape. What the software's page says as well comes from there. */
export const en = {
  htmlLang: "en",
  rooms: software.rooms,
  /** Which picture looks like him, and what's left of the software's texts for adding one. */
  adding: software.adding,
  add: software.add,
  stop: software.adding.stop,
  moment: software.him.connecting,
  empty: { title: software.him.nobody, line: "Add him, and he's ready in two minutes." },
  /** His AI. About what it costs, see `centsPerMinute` in the landing page's `plans.ts`. */
  key: {
    title: "First, he needs a key from OpenAI.",
    line: "That's his AI. Talking costs about 5 cents a minute.",
    label: "Your key from OpenAI",
    get: "Get a key",
    paste: "Paste",
    save: "Save",
    stays: "It stays on this phone and on him.",
    problems: {
      shape: software.refusals["key-shape"],
      refused: software.refusals["key-refused"],
      "no-credit":
        "The key works, but there's no credit on it. With ChatGPT Pro, it comes 7 days after you've signed up.",
      offline: "There was no answer. Is your phone online?",
      failed: software.refusals.failed,
    },
  },
  press: {
    title: software.adding.press,
    line: "When he shows up below, connect him there.",
    again: "Try again",
    problems: {
      closed: {
        title: "He isn't connected yet.",
        line: "Is he charged and right next to your phone?",
      },
      nobody: {
        title: software.adding.press,
        line: "Nobody there yet. Is he charged, and right next to your phone?",
      },
      lost: { title: "He's gone.", line: "Press him once more, then it goes on." },
      unheard: {
        title: "He didn't hear your phone.",
        line: "Turn it up, hold the two together, and press him once more.",
      },
      headphones: {
        title: "He can't hear your headphones.",
        line: "Turn them off, and press him once more.",
      },
      stranger: { title: "Then that wasn't yours.", line: "Press yours once more." },
      taken: {
        title: "He belongs to somebody else.",
        line: "If he's yours, hold him until his ring is full, and then again until it's empty. Then he forgets everything.",
      },
      "wrong-one": {
        title: "That was another Boopler.",
        line: "Hold the one you want to check until his ring is full.",
      },
      "no-bluetooth": {
        title: "Your phone doesn't find him.",
        line: "Turn on Bluetooth, and let this app use it.",
      },
      failed: { title: "That didn't work.", line: "Press him once more." },
    },
  },
  check: {
    title: "Hold him until his ring is full.",
    line: "Then let go and connect him below. If his ring is already lit, don't hold him again—just connect him.",
    lookingAwake: {
      title: "Connect him below.",
      line: "He stays awake for 3 minutes. Don't hold him again while his ring is lit—that resets him.",
    },
    reopen: "Open picker again",
    exitSetup: "Exit setup mode",
    sleep: {
      title: "Tap him once briefly.",
      line: "A short press turns his ring dark and exits setup mode safely, without erasing anything. Never hold him while his ring is lit.",
      confirm: "His ring is dark",
    },
    problems: {
      closed: {
        title: "He's still awake.",
        line: "Don't hold him again while his ring is lit—that resets him. Open the picker again, or exit setup mode safely first.",
      },
      nobody: {
        title: "Nobody connected yet.",
        line: "If his ring is lit, bring him closer and open the picker again—don't hold him again. If his ring is dark, tap Exit setup mode below.",
      },
      lost: {
        title: "Connection lost.",
        line: "If his ring is still lit, open the picker again without holding him. If his ring is dark, tap Exit setup mode below.",
      },
      unheard: {
        title: "He didn't hear your phone.",
        line: "Turn up your phone, hold the two together, and open the picker again. Don't hold him again while his ring is lit.",
      },
      headphones: {
        title: "He can't hear your headphones.",
        line: "Turn them off and open the picker again. Don't hold him again while his ring is lit.",
      },
      stranger: {
        title: "That wasn't yours.",
        line: "If yours is already lit, open the picker again without holding him. If his ring is dark, tap Exit setup mode below.",
      },
      taken: {
        title: "Not linked to this key.",
        line: "Don't hold him again while his ring is lit—tap Exit setup mode below to turn it dark safely.",
      },
      "wrong-one": {
        title: "That was another Boopler.",
        line: "If the one you want to check is already lit, open the picker again. If his ring is dark, tap Exit setup mode below.",
      },
      "no-bluetooth": {
        title: "Your phone doesn't find him.",
        line: "Turn on Bluetooth and open the picker again. Don't hold him again while his ring is lit.",
      },
      failed: {
        title: "That didn't work.",
        line: "If his ring is still lit, open the picker again without holding him. If his ring is dark, tap Exit setup mode below.",
      },
    } satisfies Record<PressProblem, { title: string; line: string }>,
  },
  wifi: {
    title: "What's the password of your Wi-Fi?",
    name: "Your Wi-Fi",
    password: "Password",
    /** The phone still has it from the last one. */
    known: "Same as before",
    /** Such as a hidden one. */
    other: "Another one…",
    otherName: "What it's called",
    connect: "Connect",
    joins: (name: string) => `He's trying “${name}”.`,
    problems: {
      "wrong-password": "That isn't the password.",
      "not-there": "He can't find this Wi-Fi from here.",
      "no-internet": "This Wi-Fi has no internet right now.",
      failed: "That didn't work. Try it once more.",
    },
  },
  room: { title: "There he is. Where does he live?", gives: "He's learning everything he needs." },
  him: {
    ready: "Press him and ask something.",
    battery: software.him.battery,
    batteryLow: software.him.batteryLow,
    percent: software.him.percent,
    charging: software.him.charging,
    batteryUnknown: "Battery not checked yet",
    checkBattery: "Check battery",
    refreshBattery: "Refresh",
    batteryJustNow: "Checked just now",
    batteryChecked: (age: string) => `Last checked ${age}`,
    batteryUnreachable: (age?: string) =>
      age ? `Unreachable · last checked ${age}` : "Couldn't reach him right now.",
    setupStillOpen: "Ring still lit? Tap him once briefly so it goes dark (don't hold).",
    age: {
      justNow: "just now",
      minutes: (count: number) => `${count} min ago`,
      hours: (count: number) => `${count} h ago`,
      days: (count: number) => (count === 1 ? "1 day ago" : `${count} days ago`),
      unknown: "earlier",
    },
  },
};

export type PhoneTexts = typeof en;
