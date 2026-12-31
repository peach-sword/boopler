import { de as software } from "../../app/locales/de.ts";
import type { PhoneTexts } from "./en.ts";

/** Everything with „du", as on the software's page and on the landing page. */
export const de: PhoneTexts = {
  htmlLang: "de-CH",
  rooms: software.rooms,
  adding: software.adding,
  add: software.add,
  stop: software.adding.stop,
  moment: software.him.connecting,
  empty: { title: software.him.nobody, line: "Füg ihn hinzu, dann ist er in zwei Minuten bereit." },
  key: {
    title: "Zuerst braucht er einen Schlüssel von OpenAI.",
    line: "Das ist seine KI. Reden kostet etwa 5 Cent pro Minute.",
    label: "Dein Schlüssel von OpenAI",
    get: "Schlüssel holen",
    paste: "Einsetzen",
    save: "Speichern",
    stays: "Er bleibt auf deinem Handy und bei ihm.",
    problems: {
      shape: software.refusals["key-shape"],
      refused: software.refusals["key-refused"],
      "no-credit":
        "Der Schlüssel stimmt, aber es ist kein Guthaben drauf. Mit ChatGPT Pro kommt es 7 Tage nach der Anmeldung.",
      offline: "Es kam keine Antwort. Ist dein Handy online?",
      failed: software.refusals.failed,
    },
  },
  press: {
    title: software.adding.press,
    line: "Wenn er unten erscheint, verbinde ihn dort.",
    again: "Nochmal versuchen",
    problems: {
      closed: {
        title: "Er ist noch nicht verbunden.",
        line: "Ist er geladen und direkt neben deinem Handy?",
      },
      nobody: {
        title: software.adding.press,
        line: "Noch niemand da. Ist er geladen und direkt neben deinem Handy?",
      },
      lost: { title: "Er ist weg.", line: "Drück ihn nochmal, dann geht es weiter." },
      unheard: {
        title: "Er hat dein Handy nicht gehört.",
        line: "Mach es lauter, halt die beiden zusammen und drück ihn nochmal.",
      },
      headphones: {
        title: "Deine Kopfhörer hört er nicht.",
        line: "Schalt sie aus und drück ihn nochmal.",
      },
      stranger: { title: "Dann war das nicht deiner.", line: "Drück deinen nochmal." },
      taken: {
        title: "Er gehört jemand anderem.",
        line: "Wenn es deiner ist, halt ihn gedrückt, bis sein Ring voll ist, und dann nochmal, bis er leer ist. Dann vergisst er alles.",
      },
      "wrong-one": {
        title: "Das war ein anderer Boopler.",
        line: "Halt den gedrückt, den du prüfen willst, bis sein Ring voll ist.",
      },
      "no-bluetooth": {
        title: "Dein Handy findet ihn nicht.",
        line: "Schalt Bluetooth ein und erlaub es dieser App.",
      },
      failed: { title: "Das hat nicht geklappt.", line: "Drück ihn nochmal." },
    },
  },
  check: {
    title: "Halt ihn gedrückt, bis sein Ring voll ist.",
    line: "Lass dann los und verbinde ihn unten. Leuchtet sein Ring schon, halt ihn nicht nochmal gedrückt—verbinde ihn einfach.",
    lookingAwake: {
      title: "Verbinde ihn unten.",
      line: "Er bleibt 3 Minuten wach. Halt ihn nicht nochmal gedrückt, solange sein Ring leuchtet—sonst setzt er sich zurück.",
    },
    reopen: "Auswahl wieder öffnen",
    exitSetup: "Einrichtungsmodus beenden",
    sleep: {
      title: "Drück ihn einmal kurz.",
      line: "Ein kurzer Druck macht seinen Ring dunkel und beendet den Einrichtungsmodus sicher, ohne etwas zu löschen. Halt ihn nie gedrückt, solange sein Ring leuchtet.",
      confirm: "Sein Ring ist dunkel",
    },
    problems: {
      closed: {
        title: "Er ist noch wach.",
        line: "Halt ihn nicht nochmal gedrückt, solange sein Ring leuchtet—sonst setzt er sich zurück. Öffne die Auswahl wieder oder beende zuerst den Einrichtungsmodus.",
      },
      nobody: {
        title: "Noch niemand verbunden.",
        line: "Leuchtet sein Ring noch, halt ihn näher und öffne die Auswahl wieder—nicht nochmal gedrückt halten. Ist sein Ring dunkel, tipp unten auf Einrichtungsmodus beenden.",
      },
      lost: {
        title: "Verbindung verloren.",
        line: "Leuchtet sein Ring noch, öffne die Auswahl wieder, ohne ihn gedrückt zu halten. Ist sein Ring dunkel, tipp unten auf Einrichtungsmodus beenden.",
      },
      unheard: {
        title: "Er hat dein Handy nicht gehört.",
        line: "Mach dein Handy lauter, halt die beiden zusammen und öffne die Auswahl wieder. Halt ihn nicht nochmal gedrückt, solange sein Ring leuchtet.",
      },
      headphones: {
        title: "Deine Kopfhörer hört er nicht.",
        line: "Schalt sie aus und öffne die Auswahl wieder. Halt ihn nicht nochmal gedrückt, solange sein Ring leuchtet.",
      },
      stranger: {
        title: "Das war nicht deiner.",
        line: "Leuchtet deiner schon, öffne die Auswahl wieder, ohne ihn gedrückt zu halten. Ist sein Ring dunkel, tipp unten auf Einrichtungsmodus beenden.",
      },
      taken: {
        title: "Anderer Schlüssel.",
        line: "Halt ihn nicht nochmal gedrückt, solange sein Ring leuchtet—beende unten den Einrichtungsmodus sicher.",
      },
      "wrong-one": {
        title: "Das war ein anderer Boopler.",
        line: "Leuchtet der richtige schon, öffne die Auswahl wieder. Ist sein Ring dunkel, tipp unten auf Einrichtungsmodus beenden.",
      },
      "no-bluetooth": {
        title: "Dein Handy findet ihn nicht.",
        line: "Schalt Bluetooth ein und öffne die Auswahl wieder. Halt ihn nicht nochmal gedrückt, solange sein Ring leuchtet.",
      },
      failed: {
        title: "Das hat nicht geklappt.",
        line: "Leuchtet sein Ring noch, öffne die Auswahl wieder, ohne ihn gedrückt zu halten. Ist sein Ring dunkel, tipp unten auf Einrichtungsmodus beenden.",
      },
    },
  },
  wifi: {
    title: "Wie ist das Passwort von deinem WLAN?",
    name: "Dein WLAN",
    password: "Passwort",
    known: "Wie vorher",
    other: "Ein anderes…",
    otherName: "Wie es heisst",
    connect: "Verbinden",
    joins: (name) => `Er versucht es mit „${name}“.`,
    problems: {
      "wrong-password": "Das ist nicht das Passwort.",
      "not-there": "Er findet dieses WLAN von hier aus nicht.",
      "no-internet": "Dieses WLAN hat gerade kein Internet.",
      failed: "Das hat nicht geklappt. Versuch es nochmal.",
    },
  },
  room: { title: "Da ist er. Wo wohnt er?", gives: "Er lernt alles, was er braucht." },
  him: {
    ready: "Drück ihn und frag etwas.",
    battery: software.him.battery,
    batteryLow: software.him.batteryLow,
    percent: software.him.percent,
    charging: software.him.charging,
    batteryUnknown: "Akku noch nicht geprüft",
    checkBattery: "Akku prüfen",
    refreshBattery: "Aktualisieren",
    batteryJustNow: "Gerade geprüft",
    batteryChecked: (age) => `Zuletzt geprüft ${age}`,
    batteryUnreachable: (age) =>
      age ? `Nicht erreichbar · zuletzt ${age}` : "Konnte ihn gerade nicht erreichen.",
    setupStillOpen:
      "Leuchtet sein Ring noch? Drück ihn einmal kurz, damit er ausgeht (nicht gedrückt halten).",
    age: {
      justNow: "gerade eben",
      minutes: (count) => `vor ${count} Min.`,
      hours: (count) => `vor ${count} Std.`,
      days: (count) => (count === 1 ? "vor 1 Tag" : `vor ${count} Tagen`),
      unknown: "früher",
    },
  },
};
