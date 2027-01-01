import { some, type Texts } from "./en.ts";

const dollars = new Intl.NumberFormat("de-CH", { style: "currency", currency: "USD" });

const megabytes = new Intl.NumberFormat("de-CH", {
  style: "unit",
  unit: "megabyte",
  maximumFractionDigits: 0,
});

const gigabytes = new Intl.NumberFormat("de-CH", {
  style: "unit",
  unit: "gigabyte",
  maximumSignificantDigits: 2,
});
const sizeOf = (bytes: number) =>
  (bytes < 1e9 ? megabytes.format(bytes / 1e6) : gigabytes.format(bytes / 1e9)).replace(
    " ",
    "\u00A0",
  );
const soFar = (done: number, all: number) => {
  let unit = all < 1e9 ? 1e6 : 1e9;
  // Always as many digits, so the number doesn't jump around.
  let digits = unit === 1e9 && done < 1e10 ? 1 : 0;
  let now = (done / unit).toLocaleString("de-CH", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  return `${now} von ${sizeOf(all)}`;
};

const hearsItself = "Dieser Computer hört und spricht selbst. Wir bekommen nie etwas davon.";

export const de: Texts = {
  htmlLang: "de-CH",
  language: "Deutsch",
  title: "Boopler",
  quote: (text) => `«${text}»`,
  rooms: {
    livingRoom: "Wohnzimmer",
    kitchen: "Küche",
    kids: "Kinderzimmer",
    office: "Büro",
    bedroom: "Schlafzimmer",
    bathroom: "Bad",
    hallway: "Flur",
    workshop: "Werkstatt",
  },
  colors: {
    green: "Grün",
    lime: "Hellgrün",
    yellow: "Gelb",
    pink: "Rosa",
    violet: "Violett",
    blue: "Blau",
    white: "Weiss",
    peach: "Pfirsich",
  },
  menu: {
    label: "Boopler",
    said: "Gesagt, getan.",
    connections: "Verbindungen",
    "runs-on": "Läuft auf",
    settings: "Einstellungen",
  },
  add: "Boopler hinzufügen",
  adding: {
    press: "Drück deinen Boopler.",
    looking: "Davon wacht er auf und meldet sich von selbst.",
    found: (count) =>
      count === 1
        ? "Da ist er. Drück ihn, dann gehört er zu dir."
        : `${count} sind wach. Drück den, den du zuerst hinzufügen willst.`,
    problems: {
      nobody: "Noch niemand da. Ist er geladen, und im selben WLAN wie dieser Computer?",
      lost: "Er war mittendrin weg. Drück ihn noch einmal.",
      taken: "Er gehört noch zu einem anderen Computer. Entferne ihn zuerst dort.",
      rival:
        "Gerade fügt auch ein anderer Computer einen hinzu. Mach es zuerst dort fertig, oder brich es dort ab.",
    },
    stop: "Doch nicht",
    isYours: "Ein neuer Boopler! Gehört er dir?",
    number: (end) => `Die Nummer auf seinem Rücken endet auf ${end}.`,
    yes: "Ja, hinzufügen",
    no: "Nein",
    glows: (color) => `Er leuchtet jetzt ${color}. Wo wohnt er?`,
    isDark: "Meiner leuchtet nicht",
    where: "Da ist er. Wo wohnt er?",
    looksLike: "Welcher sieht aus wie deiner?",
    compare: "Schau auf den in deiner Hand. Wie viel von seinem Ring leuchtet?",
    parts: [
      "Ein Viertel seines Rings",
      "Sein halber Ring",
      "Drei Viertel seines Rings",
      "Sein ganzer Ring",
    ],
    noneOfThem: "Keiner davon",
  },
  gone: "Die Software läuft gerade nicht. Diese Seite kommt von selbst zurück.",
  him: {
    battery: (percent) => `Akku ${percent} %`,
    batteryLow: (percent) => `Akku fast leer, ${percent} %`,
    percent: (percent) => `${percent}\u00A0%`,
    charging: (percent) => (percent === undefined ? "Lädt" : `Lädt, ${percent} %`),
    off: "Drück ihn und sprich.",
    dark: "Bleibt er dunkel? Zieh sein Kabel ab und halt ihn zehn Sekunden lang gedrückt.",
    connecting: "Moment…",
    listening: "Er hört zu.",
    thinking: "Er denkt nach…",
    practice: "Er übt nur.",
    giveAi: "Gib ihm deine KI",
    edit: "Ändern",
    change: "Name und Raum ändern oder ihn entfernen",
    name: "Wie heisst er?",
    room: "Wo ist er?",
    ready: "Wenn er bereit ist",
    whileThinking: "Während er nachdenkt",
    done: "Fertig",
    remove: "Entfernen",
    isSure: "Wirklich? Dann ist auch alles weg, worüber ihr geredet habt.",
    keep: "Behalten",
    nobody: "Wo ist dein Boopler?",
    nobodyLine: "Füg ihn hinzu, dann ist er in einer Minute bereit.",
  },
  shortcuts: {
    title: "Shortcuts",
    once: "Einmal drücken, und du redest mit deiner KI. Immer.",
    presses: { twice: "Zweimal", "three-times": "Dreimal", held: "Lange drücken" },
    nothing: "Noch nichts",
    choose: "Aussuchen",
    change: "Ändern",
    tryIt: "Ausprobieren",
    tryAsk: "Was er sagt, hörst du, wenn du ihn drückst.",
    done: "Erledigt.",
    what: "Was soll passieren?",
    whats: { home: "Zu Hause", add: "Eine Liste", ask: "Deine KI fragen" },
    to: { on: "An", off: "Aus", over: "An oder aus" },
    blindsTo: { on: "Hoch", off: "Runter", over: "Hoch oder runter" },
    does: { on: "an", off: "aus", over: "an oder aus" },
    blinds: { on: "hoch", off: "runter", over: "hoch oder runter" },
    more: (count) => `und ${count} mehr`,
    adds: (item, list) => `${item} auf ${list}`,
    scenes: "Szenen",
    noRoom: "Zu Hause",
    search: "Suchen",
    item: "Was kommt darauf?",
    itemSuch: "Kaffee",
    which: "Auf welche Liste?",
    says: "Was willst du fragen?",
    saysSuch: "Was steht heute in meinem Kalender?",
    noHome: "Noch ist nichts da, das er schalten kann.",
    noList: "Noch ist keine Liste da.",
    problems: {
      gone: (name) => `${name} ist nicht mehr da.`,
      door: (name) => `${name} bewegt auch eine Tür, darum hat er nichts gemacht.`,
      unseen: (name) => `Er sieht nicht, was in ${name} steckt, darum hat er nichts gemacht.`,
      failed: (name) => `${name} hat nicht geklappt.`,
    },
    clear: "Leeren",
    stop: "Abbrechen",
  },
  own: {
    name: "Dein eigenes Bild",
    place: "Zieh das Bild, bis er richtig sitzt.",
    zoom: "Zoomen kannst du mit dem Mausrad oder zwei Fingern.",
    keys: "Die Pfeiltasten verschieben es. Plus und Minus zoomen.",
    stays: "Es bleibt auf diesem Computer.",
    other: "Anderes Bild",
  },
  leaving: {
    nothing: {
      title: "Drück ihn einmal.",
      line: "Dann vergisst er alles, auch dein WLAN. Bitte gib ihn vorher nicht weg.",
    },
    everything: {
      title: "Er hat alles vergessen.",
      line: "Auch dein WLAN. Er ist jetzt wie neu.",
    },
    new: {
      title: "Er ist wieder neu.",
      line: "Vielleicht kennt er aber noch dein WLAN.",
    },
    later: "Später",
  },
  said: {
    today: "Heute",
    yesterday: "Gestern",
    nothing: "Noch nichts. Drück ihn und frag etwas.",
    here: "Das weiss nur dieser Computer.",
    working: "Er ist dran…",
    forget: "Alles vergessen",
    isSure: "Wirklich alles vergessen?",
    forgetOne: "Vergessen",
    isSureOne: "Das vergessen?",
    keep: "Behalten",
    used: {
      web: "Internet",
      weather: "Wetter",
      clock: "Uhr",
      calendar: "Kalender",
      reminders: "Erinnerungen",
      notes: "Notizen",
      files: "Dateien",
      computer: "Computer",
    },
  },
  links: {
    home: "Dein Zuhause",
    day: "Dein Tag",
    anything: "Alles, was MCP spricht",
    names: {
      "home-assistant": "Home Assistant",
      sonos: "Sonos",
      shelly: "Shelly",
      calendar: "Kalender",
      reminders: "Erinnerungen",
      messages: "Nachrichten",
      todoist: "Todoist",
      notion: "Notion",
      "google-calendar": "Google Kalender",
      gmail: "Gmail",
      devices: "Geräte",
      "lg-tv": "Fernseher von LG",
    },
    addDevice: "Gerät hinzufügen",
    deviceKnows: "Lampen, Steckdosen, Jalousien, Saugroboter und mehr.",
    holdCode: "Halt seinen Code vor die Kamera.",
    orTypeCode: "Oder tipp die 11 Zahlen daneben ein.",
    typeCode: "Tipp die 11 Zahlen von seinem Code ein.",
    noCamera: "Die Kamera ist hier nicht erlaubt.",
    whereCode: "Das Gerät muss zuerst in seiner eigenen App sein. Die gibt dir den Code.",
    findCode: "Wo ist der Code?",
    codes: [
      {
        maker: "Philips Hue",
        where: "In der Hue-App, unter Einstellungen, Smart Home. Füg dort eine weitere App hinzu.",
      },
      {
        maker: "IKEA",
        where:
          "In der App IKEA Home smart, wo du sie mit anderen Apps verbindest. Wähl den Weg mit einem Code. Es braucht den Hub «DIRIGERA».",
      },
      {
        maker: "FRITZ!",
        where:
          "Auf der Seite deiner FRITZ!Box 5690 Pro oder deines Smart Gateways, unter Smart Home, Geräte und Gruppen. Verknüpf dort ein Netzwerk.",
      },
      {
        maker: "Alle anderen",
        where:
          "In der App, in der sie schon sind, oft bei «Teilen» oder «Andere Apps». Auch Apple Home, Google Home und Alexa können das.",
      },
    ],
    aiHears: "Deine KI hört, wie es heisst und was es macht.",
    whichTv: "Welcher?",
    tvAsks:
      "Dein Fernseher fragt dich gerade. Sag mit seiner Fernbedienung Ja. Danach hört deine KI, wie er heisst und was läuft.",
    tvOn: "Damit er ihn einschalten kann, erlaub in den Einstellungen des Fernsehers das Einschalten übers WLAN. Bei neueren heisst es «Wake on LAN».",
    add: "Hinzufügen",
    deviceName: "Wie nennst du es?",
    mayUse: "Er darf es benutzen.",
    mayNotUse: "Er darf es nicht benutzen.",
    mayOnlyLook: "Er darf es anschauen, aber nichts ändern.",
    asksFirst: "Bevor er es startet, fragt er dich.",
    onlyLooks: "Er schaut nur nach. Ändern kann er hier nichts.",
    knowsNothing: "Er weiss noch nicht, was er damit anfangen soll.",
    kinds: {
      lamp: some("Lampe", "Lampen"),
      plug: some("Steckdose", "Steckdosen"),
      switch: some("Wandschalter", "Wandschalter"),
      blinds: some("Jalousie", "Jalousien"),
      opener: some("Türöffner", "Türöffner"),
      "washing machine": some("Waschmaschine", "Waschmaschinen"),
      dishwasher: some("Geschirrspüler", "Geschirrspüler"),
      dryer: some("Trockner", "Trockner"),
      lock: some("Türschloss", "Türschlösser"),
      thermostat: some("Thermostat", "Thermostate"),
      "water heater": some("Boiler", "Boiler"),
      "air conditioner": some("Klimaanlage", "Klimaanlagen"),
      fan: some("Ventilator", "Ventilatoren"),
      "air purifier": some("Luftreiniger", "Luftreiniger"),
      hood: some("Dunstabzug", "Dunstabzüge"),
      hob: some("Kochfeld", "Kochfelder"),
      oven: some("Backofen", "Backöfen"),
      microwave: some("Mikrowelle", "Mikrowellen"),
      fridge: some("Kühlschrank", "Kühlschränke"),
      vacuum: some("Saugroboter", "Saugroboter"),
      tv: some("Fernseher", "Fernseher"),
      "smoke alarm": some("Rauchmelder", "Rauchmelder"),
      sensor: some("Sensor", "Sensoren"),
    },
    knows: {
      "home-assistant": "Es kennt Philips Hue, IKEA, Sonos, Shelly und über 1000 weitere Marken.",
      shelly: "Er findet alle bei dir zu Hause. Deine KI hört, wie sie heissen und was sie machen.",
    },
    itemNames: "Wie nennst du sie?",
    mayUseThem: "Darf er sie benutzen?",
    lightsUp: "Schalte einen ein, und er leuchtet hier auf.",
    offAtFirst:
      "Steckdosen und Wandschalter sind hier aus, bis du sie erlaubst. «Mach alles aus» meint sie dann auch, also lass den Tiefkühler und den Router weg.",
    plugsOn:
      "«Mach alles aus» meint auch Steckdosen und Wandschalter, die hier an sind. Lass den Tiefkühler und den Router aus, wenn sie an bleiben sollen.",
    blindsOff:
      "Jalousien sind hier aus, bis du sie erlaubst, denn ein Garagentor sieht für ihn genauso aus.",
    blindsNote:
      "Ein Garagentor sieht für ihn genauso aus wie Jalousien. Schalte es hier aus, wenn er es nicht bewegen soll.",
    doorsOff:
      "Was eine Tür oder ein Tor öffnet, ist hier aus, bis du es erlaubst. Denn jeder in seiner Nähe könnte das verlangen, auch durch ein offenes Fenster.",
    doorsNote:
      "Jeder in seiner Nähe kann verlangen, dass er eine Tür oder ein Tor öffnet, auch durch ein offenes Fenster. Schalte es hier aus, wenn er das nicht soll.",
    locked: (count: number) =>
      count === 1
        ? "Ein weiterer hat ein Passwort, darum kann er ihn nicht benutzen."
        : `${count} weitere haben ein Passwort, darum kann er sie nicht benutzen.`,
    lookForNew: "Neue suchen",
    mayOnlyLookAll: "Er darf sie anschauen, aber nichts ändern.",
    connect: "Verbinden",
    looking: "Moment…",
    homeAddress: "Welche Adresse hat dein Home Assistant?",
    address: "Welche Adresse hat es?",
    trust:
      "Verbinde nur Dienste, denen du vertraust. Sie hören, was du sie fragst, und ihre Antwort geht an deine KI.",
    stop: "Doch nicht",
    signIn: (to) => `Erlaub es im Browser, bei ${to}.`,
    open: "Seite öffnen",
    before: {
      "google-calendar":
        "Wenn du ihn darum bittest, schaut er Termine nach, trägt sie ein, ändert und löscht sie. Was er findet, geht an deine KI, damit sie dir antworten kann. Wir sehen nichts davon.",
      gmail:
        "Wenn du ihn darum bittest, sucht und liest er deine Mails. Senden oder löschen kann er keine. Was er findet, geht an deine KI, damit sie dir antworten kann. Wir sehen nichts davon.",
      sonos:
        "Dort ist alles auf Englisch. Deine KI hört, welche Räume du hast und was läuft. Sonos arbeitet noch daran, es kann sich also ändern oder aufhören.",
    },
    trains: {
      chatgpt:
        "Google erlaubt keiner KI, damit zu trainieren. Die von OpenAI macht das, bis du «Das Modell für alle verbessern» ausschaltest.",
      mistral:
        "Google erlaubt keiner KI, damit zu trainieren. Die von Mistral macht das, bis du unter «Privacy» den Punkt «Anonymous improvement data» ausschaltest.",
      otherKey:
        "Google erlaubt keiner KI, damit zu trainieren. Schau bitte nach, ob deine das macht.",
    },
    isOff: "Ist aus",
    doesnt: "Macht sie nicht",
    google: "Weiter mit Google",
    permission: "Dein Mac fragt dich gerade. Erlaub es dort.",
    permissionTwice:
      "Dein Mac fragt dich zweimal, nach deinen Kontakten und nach der App Nachrichten. Erlaub beides.",
    smsHelp:
      "Für SMS schalte auf deinem iPhone «SMS-Weiterleitung» ein, unter Einstellungen, Apps, Nachrichten. Mit «Nachrichten in iCloud» ist sie schon an.",
    mayOpenDoors: "Er darf auch Türen, Tore und Schlösser öffnen.",
    mayMove: "Er darf die Jalousien bewegen.",
    doorHelp:
      "Dann kann das jeder in seiner Nähe verlangen, auch durch ein offenes Fenster. Solange es aus ist, startet er auch keine Szenen und Skripte, in die er nicht hineinschauen kann. Eine Tür erkennt er dort an ihrer Art oder am Namen, aber ein Schalter namens «Garage» ist für ihn eine Lampe. Nimm ihm darum weg, was er nie öffnen darf: in Home Assistant unter Einstellungen, Sprachassistenten, Verfügbarkeit.",
    doorNote:
      "Jeder in seiner Nähe kann das verlangen, auch durch ein offenes Fenster. Wenn du es hier ausschaltest, bleiben Türen zu, und er startet auch keine Szenen und Skripte, in die er nicht hineinschauen kann. Eine Tür erkennt er dort an ihrer Art oder am Namen, aber ein Schalter namens «Garage» ist für ihn eine Lampe. Nimm ihm darum weg, was er nie öffnen darf: in Home Assistant unter Einstellungen, Sprachassistenten, Verfügbarkeit.",
    again: "Noch einmal",
    failed: {
      "not-found": "Dort hat niemand geantwortet. Stimmt die Adresse?",
      "not-mcp": "Dort hat jemand geantwortet, spricht aber kein MCP.",
      "not-open": "Dort darf nur Software rein, die sie kennen. Uns kennen sie noch nicht.",
      refused: "Dann kann er es nicht benutzen. Du kannst es dir noch anders überlegen.",
      incomplete: "Bei Google hat ein Häkchen gefehlt. Versuch es noch einmal und setz alle.",
      "too-late": "Das hat zu lange gedauert.",
      keyring:
        "Der Schlüsselbund dieses Computers ist zu. Schliess ihn auf und versuch es noch einmal.",
      "wrong-code":
        "Das ist nicht der Code von einem Gerät. Such nach 11 Zahlen oder dem QR\u2011Code daneben.",
      "no-device":
        "Kein Gerät mit diesem Code antwortet. Ist es an und in diesem WLAN? Wenn es schon in einer anderen App ist, gibt dir die einen neuen Code.",
      "unknown-maker":
        "Er kennt den Hersteller dieses Geräts nicht. Wenn es ganz neu ist, hilft vielleicht ein Update dieser Software.",
      "no-tv":
        "Kein Fernseher von LG antwortet. Ist er an und in diesem WLAN? Manche brauchen noch «LG Connect Apps» in ihren Netzwerk-Einstellungen.",
      "no-shelly":
        "Er findet keinen Shelly, den er schalten kann. Haben sie Strom, und sind sie in diesem WLAN?",
      locked: "Deine Shellys haben ein Passwort. Damit kann er sie nicht benutzen.",
      withdrawn: "Das gibt es dort nicht mehr. Darum verschwindet es aus dieser Liste.",
      failed: "Das hat nicht geklappt.",
    },
    fine: "OK",
    homeHelp:
      "Dein Home Assistant lässt noch keine KI rein. Schalte darin «Model Context Protocol» ein, unter Einstellungen, System, KI.",
    guide: "Zeig mir, wie",
    macHelp: {
      calendar:
        "Dein Mac lässt ihn nicht in deinen Kalender. Schalte «Boopler» in den Systemeinstellungen ein, unter Datenschutz & Sicherheit, Kalender.",
      reminders:
        "Dein Mac lässt ihn nicht in deine Erinnerungen. Schalte «Boopler» in den Systemeinstellungen ein, unter Datenschutz & Sicherheit, Erinnerungen.",
      messages:
        "Dein Mac lässt ihn keine Nachrichten senden. Schalte «Boopler» in den Systemeinstellungen ein, unter Datenschutz & Sicherheit, bei Kontakte und bei Automation.",
    },
    openSettings: "Einstellungen öffnen",
    who: "Wer darf es benutzen?",
    onlyRead: "Er darf nachschauen, aber nichts ändern.",
    can: (count) => (count === 1 ? "Was er dort kann" : `Die ${count} Dinge, die er kann`),
    disconnect: "Trennen",
    keep: "Behalten",
    forgets: (since) =>
      `Dann muss er auch alles vergessen, worüber ihr geredet habt, seit er es am ${since} zum ersten Mal benutzt hat. Das verlangt Google.`,
    allForget:
      "Wer es benutzt hat, muss dann auch vergessen, worüber ihr seither geredet habt. Das verlangt Google.",
    signedOut: "Dort darf er nicht mehr rein.",
    forgetsOn: (day) =>
      `Bis du es wieder erlaubst, weiss er nicht mehr, worüber ihr geredet habt, solange er es benutzen durfte. Am ${day} vergisst er es endgültig. Das verlangt Google.`,
    signInAgain: "Wieder erlauben",
    unreachable: "Es antwortet gerade nicht.",
    withdrawn: "Das gibt es dort nicht mehr.",
    elsewhere: "Er benutzt es nur zu Hause, und das hier sieht nach einem anderen WLAN aus.",
    atHome: "Ich bin zu Hause",
    done: "Fertig. Er kann es jetzt benutzen.",
    doneLine: "Du kannst diese Seite schliessen.",
    notDone: "Das hat nicht geklappt.",
    notDoneLine: "Geh zurück zur Software des Booplers und versuch es noch einmal.",
  },
  notYet: "Noch nicht",
  runsOn: {
    ai: "Deine KI",
    ais: {
      chatgpt: { name: "ChatGPT", line: "Mit deinem Abo, zum Beispiel Plus oder Pro." },
      google: { name: "Google AI", line: "Mit dem Schlüssel von Pro oder Ultra." },
      claude: { name: "Claude", line: "Mit deinem Max- oder Ultra-Abo." },
      mistral: { name: "Mistral", line: "Mit deinem Pro- oder Max-Abo." },
      local: { name: "Lokale KI", line: "Auf deinem Computer. Deine Worte können dort bleiben." },
      openai: { name: "OpenAI", line: "Mit einem API-Schlüssel. Etwa 5 Cent pro Minute." },
      otherKey: { name: "Jede andere KI", line: "Mit einem API-Schlüssel." },
      practice: { name: "Üben", line: "Er piepst nur, und es kostet nichts." },
    },
    withChatGpt: "Weiter mit ChatGPT",
    onlyForYou: "Nur für dich, nicht für deine Familie.",
    otherAccount: "Ein anderes Konto",
    easy: "Ein Klick hier, und nichts zu kopieren.",
    atOpenAi: "Bei OpenAI anmelden",
    almost: "Gleich fertig.",
    allow: "Erlaub es in deinem Browser",
    isOpenThere: {
      chatgpt: "Dort ist die Seite von OpenAI offen.",
      otherKey: "Dort ist die Seite von OpenRouter offen.",
    },
    openAgain: "Noch einmal öffnen",
    stop: "Lieber nicht",
    signInFailed: {
      refused: "Dann kann er es nicht benutzen. Du kannst es dir noch anders überlegen.",
      incomplete:
        "Du hast dich angemeldet, aber dein Abo nicht freigegeben. Versuch es noch einmal und erlaub auch das.",
      failed: "Das hat nicht geklappt. Versuch es noch einmal.",
    },
    usesPlan: "Du nutzt dein ChatGPT-Abo.",
    signOut: "Abmelden",
    steps: (count) => `${count === 3 ? "Drei" : "Zwei"} kleine Schritte, nur einmal.`,
    switchOnCredit: "Schalt das API-Guthaben ein",
    creditLine: "Es gehört zu deinem Abo.",
    makeKey: "Mach einen Schlüssel und kopier ihn",
    putKey: "Setz ihn hier ein",
    open: "Öffnen",
    save: "Speichern",
    checking: "Moment…",
    stays: "Er bleibt im Schlüsselbund dieses Computers.",
    yourKey: "Dein Schlüssel",
    inKeyring: "im Schlüsselbund dieses Computers",
    yourAccount: "dein Konto bei OpenAI",
    remove: "Entfernen",
    local: {
      looking: "Er schaut sich auf diesem Computer um…",
      have: "Du hast schon lokale KI.",
      free: "Sie ist gratis und geht ohne Konto.",
      by: (maker) => `von ${maker}`,
      in: (program) => `in ${program}`,
      from: (program) => `aus ${program}`,
      byToo: (maker) => `Von ${maker}.`,
      inToo: (program) => `In ${program}.`,
      fromToo: (program) => `Aus ${program}.`,
      why: {
        passed: "Unsere Wahl, weil sie im kleinen Test gut war.",
        runs: "Unsere Wahl, weil sie schon läuft.",
        known: "Unsere Wahl, weil sie in unseren Tests gut war.",
        fits: "Unsere Wahl, weil sie hier schnell sein sollte.",
      },
      more: (count) => (count === 1 ? "1 weitere" : `${count} weitere`),
      running: (program) => (program ? `Läuft schon in ${program}.` : "Läuft schon."),
      file: (program) => `${program} ist nicht offen, aber er kann sie selbst starten.`,
      cantTell: "Wir wissen nicht, ob sie deine Worte an eine Cloud schickt.",
      others: "Sie nutzt vielleicht auch andere Computer.",
      offer: ({ hasBetter, isBetter, isQuick, isSecond, isSmall }) => {
        if (isBetter) return "Macht weniger Fehler, ist hier aber wahrscheinlich langsam.";
        if (isSecond)
          return `Sie war in unseren Tests ${isSmall ? "gut" : "die beste"}${isQuick ? "" : ", ist hier aber wahrscheinlich langsam"}.`;
        let which = hasBetter ? "Unsere Wahl für diesen Computer" : "Die beste für diesen Computer";
        if (!isQuick) return `${which}. Sie könnte hier aber langsam sein.`;
        let mistakes = isSmall && !hasBetter ? ", macht aber mehr Fehler als ChatGPT" : "";
        return `${which}. Sie sollte hier schnell antworten${mistakes}.`;
      },
      isHere: "Sie ist schon auf diesem Computer.",
      tooSmall: "Dieser Computer ist für seine eigene zu klein.",
      asleep: (program) => `Deine KI in ${program}`,
      asleepToo: (program) => `Noch mehr in ${program}`,
      open: (program) =>
        program === "LM Studio"
          ? "Öffne LM Studio und starte unter «Developer» seinen Server. Dann kann er benutzen, was du dort hast."
          : `Öffne ${program}. Dann kann er benutzen, was du dort hast.`,
      lookAgain: "Nachschauen",
      get: "Holen",
      soFar,
      bytes: sizeOf,
      almostReady: "Gleich fertig…",
      goesOn: "Es geht weiter, auch wenn du diese Seite schliesst.",
      stopGetting: "Anhalten",
      linked: "Mit LM Link kann auch ein anderer Computer von dir antworten.",
      use: "Nehmen",
      now: "Läuft",
      cantRun: (name, program) =>
        `${name} kann er nicht selbst starten. ${program ? `Öffne ${program} oder nimm eine andere.` : "Nimm eine andere."}`,
      stays: "Auf deinem Computer. Deine Worte bleiben dort.",
      unsure: "Wir wissen nicht, ob deine Worte hier bleiben.",
      other: "Eine andere",
      slow: "Dieser Computer ist langsam dafür. Mit einer anderen KI antwortet er schneller.",
      delete: "Löschen",
      problems: {
        offline: "Der Download ist abgebrochen. Ist dieser Computer online?",
        "no-room": "Auf diesem Computer ist nicht genug Platz frei.",
        "no-memory":
          "Dieser Computer hat gerade zu wenig freien Arbeitsspeicher. Schliess ein paar Programme und versuch es noch einmal.",
        failed: "Das hat nicht geklappt. Versuch es noch einmal.",
      },
    },
    other: {
      openRouter: "Hunderte KIs mit einem Konto. Du zahlst dort, was du brauchst.",
      signIn: "Anmelden",
      byHand: "Mit Adresse und Schlüssel",
      address: "Ihre Adresse",
      key: "Dein Schlüssel, falls sie einen braucht",
      isSaved: "Er ist im Schlüsselbund",
      next: "Weiter",
      model: "Welches Modell?",
      use: "Nehmen",
      at: (host) => `bei ${host}`,
      otherModel: "Ein anderes Modell",
    },
    after: (seconds) => `nach ${seconds.toFixed(1)} Sekunden`,
    testing: "Er findet noch heraus, ob sie auch tut, was sie sagt…",
    tested: (right, all) =>
      right === all
        ? "In einem kleinen Test hat sie alles richtig gemacht."
        : right === all - 1
          ? `In einem kleinen Test hat sie ${right} von ${all} Dingen richtig gemacht.`
          : `In einem kleinen Test hat sie nur ${right} von ${all} Dingen getan, obwohl sie etwas anderes sagt. Nimm lieber eine andere.`,
    hearing: {
      small: {
        name: "Ohren und Stimme",
        says: "Deine Stimme verlässt diesen Computer nie.",
        trying: "Er probiert seine Stimme aus…",
      },
      better: {
        name: "Bessere Ohren",
        says: "Er versteht mehr, quer durchs Zimmer und wenn andere reden.",
        trying: "Er probiert sie an…",
      },
      get: "Holen",
      goesOn: "Es geht weiter, auch wenn du diese Seite schliesst.",
      stop: "Anhalten",
      works: (seconds) => `Er antwortet nach etwa ${seconds.toFixed(1)}\u00a0Sekunden.`,
      remove: "Löschen",
      tooSlow: "Damit wäre er hier zu langsam, darum behält er die ersten.",
      tooWeak: "Dieser Computer ist zu langsam, um für ihn zu hören und zu sprechen.",
      never:
        "Dieser Computer kann leider nicht für ihn hören und sprechen. Dafür braucht es einen Mac mit Apple-Chip oder einen PC mit Linux.",
      instead: "Mit einem API-Schlüssel von OpenAI braucht er das nicht.",
      again: "Noch einmal",
      problems: {
        offline: "Der Download ist abgebrochen. Ist dieser Computer online?",
        "no-room": "Auf diesem Computer ist nicht genug Platz frei.",
        failed: "Das hat nicht geklappt. Versuch es noch einmal.",
      },
    },
    voices: {
      title: "Stimme",
      his: (name) => `Seine Stimme: ${name}`,
      play: (name) => `${name} anhören`,
      stop: (name) => `${name} anhalten`,
      sample: "Hallo! So klinge ich. Was kann ich für dich tun?",
      line: "Sie gilt ab dem nächsten Gespräch. Alle Stimmen macht ein Computer.",
      wrong: "Das hat nicht geklappt. Versuch es noch einmal.",
      about: {
        own: "Deine eigene Stimme",
        jonas: "Junger Mann, entspannt",
        vera: "Frau, ruhig",
        marin: "Frau, die übliche von OpenAI",
        cedar: "Mann",
        juni: "Frau, für Deutsch gemacht",
        nuri: "Frau, für Deutsch gemacht",
        flitz: "Mann, für Deutsch gemacht",
        gleam: "Frau, amerikanisch",
        meridian: "Mann, amerikanisch",
      },
    },
    words: "Deine Worte",
    where: {
      chatgpt: { go: "Sie gehen als Text an OpenAI.", line: hearsItself },
      google: { go: "Sie gehen an Google.", line: "Wir bekommen nie etwas davon." },
      claude: {
        go: "Sie gehen als Text an Anthropic.",
        line: `${hearsItself} Anthropic trainiert seine KI nicht damit.`,
      },
      mistral: { go: "Sie gehen als Text an Mistral.", line: hearsItself },
      local: {
        go: "Sie bleiben zu Hause.",
        line: "Nur was er im Internet nachschaut, verlässt diesen Computer.",
      },
      either: {
        go: "Sie können zu Hause bleiben.",
        line: "Manche dieser KIs nutzen vielleicht auch andere Computer, und dann steht das dabei.",
      },
      unsure: {
        go: "Das wissen wir nicht.",
        line: "Deine KI antwortet auf diesem Computer, könnte sie aber an einen anderen weiterschicken oder an eine Cloud.",
      },
      openai: {
        go: "Sie gehen als Ton an OpenAI.",
        line: "Wir bekommen nie etwas davon. OpenAI trainiert seine KI nicht damit.",
      },
      otherKey: { go: "Sie gehen als Text an diese KI.", line: hearsItself },
      practice: { go: "Sie bleiben hier.", line: "Er versteht sie nicht. Er piepst nur." },
    },
    trains: {
      chatgpt:
        "OpenAI trainiert seine KI damit, bis du «Das Modell für alle verbessern» ausschaltest.",
      mistral:
        "Mistral trainiert seine KI damit, bis du unter «Privacy» den Punkt «Anonymous improvement data» ausschaltest.",
    },
    notWithGoogle: "Du hast Google verbunden, und Google erlaubt das nicht mit deinen Daten dort.",
    maybeWithGoogle:
      "Du hast Google verbunden, und Google erlaubt keiner KI, mit deinen Daten dort zu trainieren. Schau bitte nach, ob deine das macht.",
    switchOff: "Ausschalten",
    month: "Diesen Monat",
    noExtra: "Keine Zusatzkosten.",
    covered: {
      plan: "Das ist in deinem Abo drin.",
      claude: "Das zahlt das Guthaben aus deinem Abo.",
    },
    usage: "Nutzung verwalten",
    dollars: (amount) => dollars.format(amount),
    minutes: (minutes) =>
      minutes === 1 ? "für 1 Minute Gespräch" : `für ${minutes} Minuten Gespräch`,
    isMore: "Mindestens. Der Rest ist noch nicht abgerechnet.",
    limit: (amount) => `Bei ${amount} Dollar hört er auf. So wird es nie aus Versehen teuer.`,
    isOver: (amount) => `Du hast ${amount} Dollar erreicht. Am Ersten ist er wieder da.`,
    free: "Das kostet nichts.",
    depends: "Das hängt von deiner KI ab.",
    dependsLine: "Was es kostet, steht auf ihrer eigenen Seite.",
    computer: "Dein Computer",
    computerLine: "Er geht, solange der Computer läuft.",
  },
  trouble: {
    key: "Deine KI hat den Schlüssel nicht angenommen.",
    money: "Bei deiner KI ist kein Guthaben mehr da, oder das Limit für diesen Monat ist erreicht.",
    signedOut: "Melde dich bitte noch einmal bei ChatGPT an.",
    planClosed: "ChatGPT lässt ihn mit diesem Abo nicht rein.",
    planLimit: "Dein ChatGPT-Abo ist für den Moment am Limit.",
    notHere: "Er findet deine KI auf diesem Computer nicht mehr. Läuft ihr Programm?",
    offline: "Er hat deine KI nicht erreicht. Ist dieser Computer online?",
    contentFiltered: "OpenAI hat das Gespräch beendet.",
    other: "Das hat nicht geklappt. Drück ihn noch einmal.",
    serviceClosed: (name) => `${name} lässt ihn nicht mehr rein.`,
    deaf: "Mit dieser KI kann er noch nicht hören.",
    look: "Nachsehen",
  },
  refusals: {
    "not-allowed": "Das geht nicht.",
    "unknown-boopler": "Er ist nicht mehr hier.",
    "not-yet": "Das geht noch nicht.",
    "key-shape": "Das sieht nicht wie dessen Schlüssel aus. Hast du ihn ganz kopiert?",
    "key-refused": "Der Schlüssel wurde nicht angenommen. Hast du ihn ganz kopiert?",
    "key-no-credit": "Der Schlüssel stimmt, aber es ist kein Guthaben mehr da.",
    "key-missing": "Dafür braucht er zuerst einen Schlüssel.",
    "key-store":
      "Der Schlüsselbund dieses Computers ist zu. Schliess ihn auf und versuch es noch einmal.",
    "address-wrong": "An dieser Adresse ist keine KI. Die meisten enden mit /v1.",
    elsewhere: "Er benutzt sie nur zu Hause, und das hier sieht nach einem anderen WLAN aus.",
    "shortcut-door":
      "Diese bewegt auch eine Tür oder ein Schloss. Darum geht sie nicht mit einem Druck.",
    "shortcut-unseen":
      "Er sieht nicht, was in dieser steckt. Sie könnte eine Tür öffnen, darum geht sie nicht mit einem Druck.",
    "shortcut-gone": "Das ist nicht mehr da.",
    "shortcut-failed": "Das hat nicht geklappt. Versuch es noch einmal.",
    "picture-format":
      "Dieser Computer kann diese Art von Bild nicht öffnen, zum Beispiel HEIC vom iPhone. Speichere es als JPEG und versuch es noch einmal.",
    "picture-unreadable": "Das ist kein Bild, oder es ist beschädigt.",
    "picture-too-large": "Dieses Bild ist zu gross.",
    offline: "Es kam keine Antwort. Ist dieser Computer online?",
    failed: "Das hat nicht geklappt. Versuch es noch einmal.",
  },
  settings: {
    careful: "Wie vorsichtig soll er sein?",
    carefulLevels: {
      careful: {
        name: "Vorsichtig",
        line: "Er fragt, bevor er etwas macht, das sich schwer rückgängig machen lässt. Türen bleiben zu, bis du sie erlaubst.",
      },
      relaxed: {
        name: "Locker",
        line: "Er macht sofort, was du klar sagst, auch bei Türen. Er fragt nur noch, bevor er eine Nachricht schickt.",
      },
      "without-asking": {
        name: "Ohne Nachfragen",
        line: "Er macht alles, was er versteht. «Mach alles aus» kann dann auch die Gefriertruhe ausschalten und die Haustür aufschliessen.",
      },
    },
    carefulLine: "Das kannst du nur hier ändern, nicht mit der Stimme.",
    carefulYes: "Ja, ohne Nachfragen",
    carefulNo: "Doch nicht",
    off: "Er geht von selbst aus nach",
    offSteps: { 15: "15 Sekunden", 30: "30 Sekunden", 60: "1 Minute", 120: "2 Minuten" },
    offLine: "So lange wartet er, ob noch jemand etwas sagt.",
    quieter: "Wenn du ihm ins Wort fällst, wird er",
    quieterSteps: {
      0: "nicht leiser",
      6: "etwas leiser",
      12: "deutlich leiser",
      20: "viel leiser",
    },
    language: "Sprache",
    look: "Aussehen",
    looks: { computer: "Wie der Computer", light: "Hell", dark: "Dunkel" },
    instructions: "Was er wissen soll",
    instructionsLine:
      "In deinen Worten, zum Beispiel «Wir essen kein Fleisch» oder «Fass dich kurz».",
    save: "Speichern",
    saved: "Gespeichert.",
    ours: "Was wir ihm sagen",
    nerds: "Für Nerds",
    version: "Version",
    address: "Die Boopler verbinden sich mit",
    folder: "Alles liegt in",
  },
};
