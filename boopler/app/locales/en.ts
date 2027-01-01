const dollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  currencyDisplay: "narrowSymbol",
});

const megabytes = new Intl.NumberFormat("en-US", {
  style: "unit",
  unit: "megabyte",
  maximumFractionDigits: 0,
});

/** Such as "Lamp" for one of them, and "8 lamps" for several. */
export const some = (one: string, many: string) => (count: number) =>
  count === 1 ? one : `${count} ${many}`;

/** A large one has no digit behind the point. A number and its unit never come apart, because the space between them is one that doesn't break. */
const gigabytes = new Intl.NumberFormat("en-US", {
  style: "unit",
  unit: "gigabyte",
  maximumSignificantDigits: 2,
});
const sizeOf = (bytes: number) =>
  (bytes < 1e9 ? megabytes.format(bytes / 1e6) : gigabytes.format(bytes / 1e9)).replace(
    " ",
    "\u00A0",
  );
/** Such as "3.2 of 14 GB". */
const soFar = (done: number, all: number) => {
  let unit = all < 1e9 ? 1e6 : 1e9;
  // Always as many digits, so the number doesn't jump around.
  let digits = unit === 1e9 && done < 1e10 ? 1 : 0;
  let now = (done / unit).toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  return `${now} of ${sizeOf(all)}`;
};

/** What he knows about one that he brings himself, before he has it. */
export interface Offer {
  isSmall: boolean;
  isQuick: boolean;
  /** Another one would make fewer mistakes, and is only slow here. */
  hasBetter: boolean;
  /** This is that other one. */
  isBetter: boolean;
  /** Somebody has local AI already, so this is only one more. */
  isSecond: boolean;
}

/** For every AI that only knows text. */
const hearsItself = "This computer listens and speaks by itself. We never get any of it.";

/** All texts of the page. The German ones have the same shape, and the browser loads both. */
export const en = {
  htmlLang: "en",
  language: "English",
  title: "Boopler",
  quote: (text: string) => `“${text}”`,
  rooms: {
    livingRoom: "Living room",
    kitchen: "Kitchen",
    kids: "Kids' room",
    office: "Office",
    bedroom: "Bedroom",
    bathroom: "Bathroom",
    hallway: "Hallway",
    workshop: "Workshop",
  },
  colors: {
    green: "Green",
    lime: "Lime",
    yellow: "Yellow",
    pink: "Pink",
    violet: "Violet",
    blue: "Blue",
    white: "White",
    peach: "Peach",
  },
  menu: {
    label: "Boopler",
    said: "Said. Done.",
    connections: "Connections",
    "runs-on": "Runs on",
    settings: "Settings",
  },
  add: "Add a Boopler",
  adding: {
    press: "Press your Boopler.",
    looking: "That wakes him up, and he gets in touch by himself.",
    found: (count: number) =>
      count === 1
        ? "There he is. Press him, and he's yours."
        : `${count} of them are awake. Press the one you want to add first.`,
    problems: {
      nobody: "Nobody there yet. Is he charged, and in the same Wi-Fi as this computer?",
      lost: "He was gone in the middle of it. Press him once more.",
      taken: "He still belongs to another computer. Remove him there first.",
      rival: "Another computer is adding one right now. Finish it there first, or stop it there.",
    },
    stop: "Never mind",
    isYours: "A new Boopler! Is he yours?",
    number: (end: string) => `The number on his back ends in ${end}.`,
    yes: "Yes, add him",
    no: "No",
    glows: (color: string) => `He's glowing ${color} now. Where does he live?`,
    /** Then it's somebody else's, and not the one in their hand. */
    isDark: "Mine isn't glowing",
    where: "There he is. Where does he live?",
    looksLike: "Which one looks like him?",
    compare: "Look at the one in your hand. How much of his ring is lit?",
    parts: [
      "A quarter of his ring",
      "Half of his ring",
      "Three quarters of his ring",
      "All of his ring",
    ],
    /** Then somebody else's got in, and he's off the list again. */
    noneOfThem: "None of these",
  },
  gone: "The software isn't running right now. This page comes back by itself.",
  him: {
    battery: (percent: number) => `Battery ${percent}%`,
    batteryLow: (percent: number) => `Low battery, ${percent}%`,
    percent: (percent: number) => `${percent}%`,
    charging: (percent?: number) => (percent === undefined ? "Charging" : `Charging, ${percent}%`),
    off: "Press him and talk.",
    /** He hasn't come for days. Nobody knows whether he can't, or whether nobody needed him. */
    dark: "Does he stay dark? Unplug him and hold him for ten seconds.",
    connecting: "One moment…",
    listening: "He's listening.",
    thinking: "He's thinking…",
    practice: "He's only practicing.",
    giveAi: "Give him your AI",
    edit: "Edit",
    change: "Change his name and room, or remove him",
    name: "What's he called?",
    room: "Where is he?",
    /** Above the colors that his ring shows. The second one also runs around while he connects. */
    ready: "When he's ready",
    whileThinking: "While he's thinking",
    done: "Done",
    remove: "Remove him",
    isSure: "Really? Then everything you've talked about is gone, too.",
    keep: "Keep him",
    nobody: "Where's your Boopler?",
    nobodyLine: "Add him, and he's ready in a minute.",
  },
  /** People's own picture of the place where he is. */
  shortcuts: {
    title: "Shortcuts",
    once: "One press always talks to your AI.",
    presses: { twice: "Twice", "three-times": "Three times", held: "Long press" },
    nothing: "Nothing yet",
    choose: "Choose",
    change: "Change",
    tryIt: "Try it",
    /** Only he himself can open his microphone. */
    tryAsk: "To try what he says, press him.",
    done: "Done.",
    what: "What should it do?",
    whats: { home: "At home", add: "A list", ask: "Ask your AI" },
    to: { on: "On", off: "Off", over: "On or off" },
    blindsTo: { on: "Up", off: "Down", over: "Up or down" },
    /** Behind the name of a lamp or a blind. */
    does: { on: "on", off: "off", over: "on or off" },
    blinds: { on: "up", off: "down", over: "up or down" },
    more: (count: number) => `and ${count} more`,
    adds: (item: string, list: string) => `${item} on ${list}`,
    scenes: "Scenes",
    noRoom: "At home",
    search: "Search",
    item: "What goes on it?",
    itemSuch: "Coffee",
    which: "On which list?",
    says: "What do you want to ask?",
    saysSuch: "What's on my calendar today?",
    noHome: "There's nothing yet that he can switch.",
    noList: "There's no list yet.",
    problems: {
      gone: (name: string) => `${name} isn't there any more.`,
      door: (name: string) => `${name} also moves a door, so he left it alone.`,
      unseen: (name: string) => `He can't see what's in ${name}, so he left it alone.`,
      failed: (name: string) => `${name} didn't work.`,
    },
    clear: "Clear",
    stop: "Never mind",
  },
  own: {
    name: "Your own picture",
    place: "Drag the picture until he's in the right spot.",
    zoom: "Zoom with the wheel or two fingers.",
    /** For screen readers. */
    keys: "The arrow keys move it. Plus and minus zoom.",
    stays: "It stays on this computer.",
    other: "Another picture",
  },
  /** Somebody has removed him. Only he can forget the Wi-Fi, so a sleeping one has to be pressed. */
  leaving: {
    /** As long as he hasn't said anything. */
    nothing: {
      title: "Press him once.",
      line: "Then he forgets everything, your Wi-Fi as well. Please don't give him away before that.",
    },
    everything: {
      title: "He's forgotten everything.",
      line: "Your Wi-Fi as well. He's like new now.",
    },
    /** His program is older than this question, so he couldn't say more. */
    new: {
      title: "He's new again.",
      line: "But he may still know your Wi-Fi.",
    },
    /** He hears it whenever somebody presses him the next time. */
    later: "Later",
  },
  said: {
    today: "Today",
    yesterday: "Yesterday",
    nothing: "Nothing yet. Press him and ask something.",
    here: "Only this computer knows it.",
    working: "He's on it…",
    forget: "Forget all of it",
    isSure: "Forget everything?",
    forgetOne: "Forget",
    isSureOne: "Forget this?",
    keep: "Keep it",
    /** What he used for an answer. */
    used: {
      web: "Web",
      weather: "Weather",
      clock: "Clock",
      calendar: "Calendar",
      reminders: "Reminders",
      notes: "Notes",
      files: "Files",
      computer: "Computer",
    },
  },
  links: {
    home: "Your home",
    day: "Your day",
    anything: "Anything that speaks MCP",
    names: {
      "home-assistant": "Home Assistant",
      sonos: "Sonos",
      shelly: "Shelly",
      calendar: "Calendar",
      reminders: "Reminders",
      messages: "Messages",
      todoist: "Todoist",
      notion: "Notion",
      "google-calendar": "Google Calendar",
      gmail: "Gmail",
      devices: "Devices",
      "lg-tv": "LG TV",
    },
    /** The name of the standard behind it is nowhere, see "Before customers get it" in the README of `software/devices`. */
    addDevice: "Add a device",
    deviceKnows: "Lamps, plugs, blinds, robot vacuums, and more.",
    holdCode: "Hold its code in front of the camera.",
    orTypeCode: "Or type the 11 numbers next to it.",
    typeCode: "Type the 11 numbers of its code.",
    noCamera: "The camera isn't allowed here.",
    whereCode: "The device has to be in its own app first. That app gives you the code.",
    findCode: "Where's the code?",
    /** From the makers' own guides, see "Where people find the code" in the README of `software/devices`. Without the name of the standard. */
    codes: [
      {
        maker: "Philips Hue",
        where: "In the Hue app, under Settings, Smart home. Add another app there.",
      },
      {
        maker: "IKEA",
        where:
          "In the IKEA Home smart app, where you connect it with other apps. Pick the way with a code. It takes the hub “DIRIGERA”.",
      },
      {
        maker: "FRITZ!",
        where:
          "On the page of your FRITZ!Box 5690 Pro or Smart Gateway, under Smart Home, Devices and Groups. Link a network there.",
      },
      {
        maker: "Any other",
        where:
          "In the app that has it already, often at “Share” or “Other apps”. Apple Home, Google Home, and Alexa can do that, too.",
      },
    ],
    aiHears: "Your AI hears its name, and what it's doing.",
    whichTv: "Which one?",
    tvAsks:
      "Your TV is asking you right now. Say yes with its remote. After that, your AI hears its name, and what's on.",
    /** The names in its settings, see `LG.md` in `shared/connections`. */
    tvOn: "To turn it on, he needs “Turn on via Wi-Fi” in the TV's settings. On newer ones, it's called “Wake on LAN”.",
    add: "Add",
    deviceName: "What do you call it?",
    mayUse: "He may use it.",
    mayNotUse: "He may not use it.",
    mayOnlyLook: "He may look at it, but change nothing.",
    asksFirst: "Before he starts it, he asks you.",
    onlyLooks: "He only looks at it. He can't change anything here.",
    /** Such as a button for the wall. */
    knowsNothing: "He doesn't know what to do with it yet.",
    kinds: {
      lamp: some("Lamp", "lamps"),
      plug: some("Plug", "plugs"),
      switch: some("Wall switch", "wall switches"),
      blinds: some("Blinds", "blinds"),
      opener: some("Door opener", "door openers"),
      "washing machine": some("Washing machine", "washing machines"),
      dishwasher: some("Dishwasher", "dishwashers"),
      dryer: some("Dryer", "dryers"),
      lock: some("Door lock", "door locks"),
      thermostat: some("Thermostat", "thermostats"),
      "water heater": some("Water heater", "water heaters"),
      "air conditioner": some("Air conditioner", "air conditioners"),
      fan: some("Fan", "fans"),
      "air purifier": some("Air purifier", "air purifiers"),
      hood: some("Cooker hood", "cooker hoods"),
      hob: some("Cooktop", "cooktops"),
      oven: some("Oven", "ovens"),
      microwave: some("Microwave", "microwaves"),
      fridge: some("Fridge", "fridges"),
      vacuum: some("Robot vacuum", "robot vacuums"),
      tv: some("TV", "TVs"),
      "smoke alarm": some("Smoke alarm", "smoke alarms"),
      sensor: some("Sensor", "sensors"),
    },
    /** Below the name of a service, before somebody connects it. */
    knows: {
      /** Plain brand names only; never use restricted smart-home certification marks here. */
      "home-assistant": "It knows Philips Hue, IKEA, Sonos, Shelly, and over 1,000 more brands.",
      shelly: "He finds all of them at home. Your AI hears their names, and what they're doing.",
    },
    itemNames: "What do you call them?",
    mayUseThem: "May he use them?",
    lightsUp: "Switch one on, and it lights up here.",
    /** Whoever allows one also allows this. So don't shorten the second half, see `SHELLY.md` in `shared/connections`. */
    offAtFirst:
      "Plugs and wall switches are off here until you allow them. “Turn everything off” then means them, too, so leave out the freezer and the router.",
    plugsOn:
      "“Turn everything off” also means plugs and wall switches that are on here. Leave out the freezer and the router if they should stay on.",
    blindsOff:
      "Blinds are off here until you allow them, because a garage door looks the same to him.",
    blindsNote:
      "A garage door looks the same to him as blinds, so switch it off here if he shouldn't move it.",
    /** Whoever allows one has to know this, see `doors.ts` in `shared/connections/devices`. */
    doorsOff:
      "What opens a door or a gate is off here until you allow it, because anybody near him could ask for it, also through an open window.",
    doorsNote:
      "Anybody near him can ask to open a door or a gate, also through an open window. Switch it off here if he shouldn't.",
    locked: (count: number) =>
      count === 1
        ? "One more has a password, so he can't use it."
        : `${count} more have a password, so he can't use them.`,
    lookForNew: "Look for new ones",
    mayOnlyLookAll: "He may look at them, but change nothing.",
    connect: "Connect",
    looking: "One moment…",
    homeAddress: "What's the address of your Home Assistant?",
    address: "What's its address?",
    trust:
      "Only connect services you trust. They hear what you ask them, and what they answer goes to your AI.",
    stop: "Never mind",
    signIn: (to: string) => `Allow it in your browser, at ${to}.`,
    open: "Open that page",
    /** What people read right before they say yes there. Google wants that, and `SONOS.md` in `shared/connections` says why Sonos has one. */
    before: {
      "google-calendar":
        "When you ask, he looks up, adds, changes, and deletes appointments. What he finds goes to your AI, so it can answer you. We never see any of it.",
      gmail:
        "When you ask, he searches and reads your emails. He can't send or delete any. What he finds goes to your AI, so it can answer you. We never see any of it.",
      sonos:
        "Your AI hears which rooms you have, and what's playing. Sonos is still working on this, so it may change or end.",
    },
    /** Right after `before`, if his AI is one of these. The switches are called exactly like that there. */
    trains: {
      chatgpt:
        "Google doesn't allow any AI to train with that. OpenAI's does until you switch off “Improve the model for everyone”.",
      mistral:
        "Google doesn't allow any AI to train with that. Mistral's does until you switch off “Anonymous improvement data” under Privacy.",
      /** With an address and a key. At OpenRouter, nobody trains. */
      otherKey: "Google doesn't allow any AI to train with that. Please check whether yours does.",
    },
    /** People click it after they've switched it off there, or after they've checked an AI with an address of its own. */
    isOff: "It's off",
    doesnt: "It doesn't",
    google: "Continue with Google",
    permission: "Your Mac is asking you right now. Allow it there.",
    /** For Messages. */
    permissionTwice: "Your Mac asks you twice, for your contacts and for Messages. Allow both.",
    /** What Apple calls it: https://support.apple.com/102545 */
    smsHelp:
      "For SMS, switch on “Text Message Forwarding” on your iPhone, under Settings, Apps, Messages. With Messages in iCloud, it's on already.",
    /** He never moves a door there, but these can: "Doors, gates and locks" in the README of `shared/connections`. The place in Home Assistant's own words. */
    mayOpenDoors: "He may also open doors, gates and locks.",
    /** For a device with a code. Below it stands `blindsOff`. */
    mayMove: "He may move the blinds.",
    doorHelp:
      "Then anybody near him can ask for it, also through an open window. As long as it's off, he also starts no scene or script that he can't look into. He recognizes a door by its kind or its name there, but a switch called “Garage” is a lamp to him. So take away what he must never open: in Home Assistant, under Settings, Voice assistants, Expose.",
    doorNote:
      "Anybody near him can ask for it, also through an open window. If you switch it off here, doors stay shut and he starts no scene or script that he can't look into. He recognizes a door by its kind or its name there, but a switch called “Garage” is a lamp to him. So take away what he must never open: in Home Assistant, under Settings, Voice assistants, Expose.",
    again: "Try again",
    failed: {
      "not-found": "Nobody answered there. Is the address right?",
      "not-mcp": "Somebody answered, but it doesn't speak MCP.",
      "not-open": "They only let in software that they know. They don't know us yet.",
      refused: "Then he can't use it. You can still change your mind.",
      incomplete: "You left out a tick at Google. Try again, and tick everything.",
      "too-late": "That took too long.",
      keyring: "The keyring of this computer is closed. Unlock it and try again.",
      "wrong-code":
        "That isn't the code of a device. Look for 11 numbers, or the QR code next to them.",
      "no-device":
        "No device with this code answers. Is it on, and in this Wi-Fi? If another app has it already, that app gives you a new code.",
      "unknown-maker":
        "He doesn't know the maker of this device. If it's very new, an update of this software may help.",
      "no-tv":
        "No LG TV answers. Is it on, and in this Wi-Fi? Some also need “LG Connect Apps” in their network settings.",
      "no-shelly": "He finds no Shelly that he can switch. Are they on, and in this Wi-Fi?",
      locked: "Your Shellys have a password. He can't use them with one.",
      withdrawn: "They don't offer this any more, so it disappears from this list.",
      failed: "That didn't work.",
    },
    fine: "OK",
    homeHelp:
      "Your Home Assistant doesn't let AIs in yet. Switch on “Model Context Protocol” in it, under Settings, System, AI.",
    guide: "Show me how",
    macHelp: {
      calendar:
        "Your Mac doesn't let him into your calendar. Switch on “Boopler” in the System Settings, under Privacy & Security, Calendars.",
      reminders:
        "Your Mac doesn't let him into your reminders. Switch on “Boopler” in the System Settings, under Privacy & Security, Reminders.",
      messages:
        "Your Mac doesn't let him send messages. Switch on “Boopler” in the System Settings, under Privacy & Security, in both Contacts and Automation.",
    },
    openSettings: "Open the settings",
    who: "Who may use it?",
    onlyRead: "He may look things up, but change nothing.",
    can: (count: number) =>
      count === 1 ? "What he can do there" : `The ${count} things he can do`,
    disconnect: "Disconnect",
    keep: "Keep it",
    /** Only at Google's, and only once somebody has used it. Without the reason, it would look as if we wanted that. */
    forgets: (since: string) =>
      `Then he also has to forget everything you've talked about since he first used it on ${since}. That's Google's rule.`,
    /** With several, each one has a day of his own. */
    allForget:
      "Then whoever has used it also has to forget what you've talked about since then. That's Google's rule.",
    signedOut: "It doesn't let him in any more.",
    /** Only at Google's, as in `forgets`. */
    forgetsOn: (day: string) =>
      `Until you allow it again, he doesn't remember what you talked about while he could use it. On ${day}, he forgets it for good. That's Google's rule.`,
    signInAgain: "Allow it again",
    unreachable: "It doesn't answer right now.",
    withdrawn: "They don't offer this any more.",
    /** Without encryption, he only talks to it where somebody has connected it. */
    elsewhere: "He only uses it at home, and this looks like another Wi-Fi.",
    atHome: "I'm at home",
    done: "Done. He can use it now.",
    doneLine: "You can close this page.",
    notDone: "That didn't work.",
    notDoneLine: "Go back to the Boopler's software and try it once more.",
  },
  notYet: "Not yet",
  runsOn: {
    ai: "Your AI",
    ais: {
      chatgpt: { name: "ChatGPT", line: "With your plan, such as Plus or Pro." },
      google: { name: "Google AI", line: "With the key from Pro or Ultra." },
      claude: { name: "Claude", line: "With your Max or Ultra plan." },
      mistral: { name: "Mistral", line: "With your Pro or Max plan." },
      local: { name: "Local AI", line: "On your computer. Your words can stay there." },
      openai: { name: "OpenAI", line: "With an API key. About 5 cents a minute." },
      otherKey: { name: "Any other AI", line: "With an API key." },
      practice: { name: "Practice", line: "He only beeps, and it costs nothing." },
    },
    /** OpenAI wants exactly these words on the button. */
    withChatGpt: "Continue with ChatGPT",
    /** "Another user's activity must not trigger requests to the authenticated user's account", as OpenAI's terms say. */
    onlyForYou: "Only for you, not your family.",
    otherAccount: "Another account",
    /** The page of OpenAI or of OpenRouter does the rest. */
    easy: "One click here, and nothing to copy.",
    atOpenAi: "Sign in at OpenAI",
    almost: "Almost done.",
    allow: "Allow it in your browser",
    isOpenThere: {
      chatgpt: "The page of OpenAI is open there.",
      otherKey: "The page of OpenRouter is open there.",
    },
    openAgain: "Open it again",
    stop: "Never mind",
    signInFailed: {
      refused: "Then he can't use it. You can still change your mind.",
      incomplete:
        "You signed in, but didn't let him use your plan. Try again, and allow that, too.",
      failed: "That didn't work. Try it once more.",
    },
    usesPlan: "You're using your ChatGPT plan.",
    signOut: "Sign out",
    /** How people get a key. The last step is the field for it. */
    steps: (count: number) => `${count === 3 ? "Three" : "Two"} small steps, only once.`,
    switchOnCredit: "Switch on the API credit",
    creditLine: "It comes with your plan.",
    makeKey: "Make a key and copy it",
    putKey: "Put it in here",
    open: "Open",
    save: "Save",
    checking: "One moment…",
    stays: "It stays in the keyring of this computer.",
    /** What he runs on, once somebody has given it to him. */
    yourKey: "Your key",
    inKeyring: "in the keyring of this computer",
    yourAccount: "your account at OpenAI",
    remove: "Remove it",
    /** The AIs on this computer. */
    local: {
      looking: "He's looking around on this computer…",
      /** Above the one that he suggests. */
      have: "You already have local AI.",
      free: "It's free. No account needed.",
      /** Below its name stands who made it, or the program that it belongs to. For one of the others, that's part of a sentence. */
      by: (maker: string) => `by ${maker}`,
      in: (program: string) => `in ${program}`,
      from: (program: string) => `from ${program}`,
      byToo: (maker: string) => `By ${maker}.`,
      inToo: (program: string) => `In ${program}.`,
      fromToo: (program: string) => `From ${program}.`,
      why: {
        passed: "Our pick, because it did well in the small test.",
        runs: "Our pick, because it's already running.",
        known: "Our pick, because it did well in our tests.",
        fits: "Our pick, because it should be fast here.",
      },
      more: (count: number) => `${count} more`,
      running: (program: string) =>
        program ? `Already running in ${program}.` : "Already running.",
      /** Only its file, because that program isn't open. */
      file: (program: string) => `${program} isn't open, but he can run it himself.`,
      cantTell: "We can't tell whether it sends your words to a cloud.",
      /** It runs its models itself, but LM Studio can also do that on another computer, for example. */
      others: "It may also use other computers.",
      /** For what he brings himself. */
      offer: ({ hasBetter, isBetter, isQuick, isSecond, isSmall }: Offer) => {
        if (isBetter) return "Makes fewer mistakes, but will probably be slow here.";
        if (isSecond)
          return `It did ${isSmall ? "well" : "best"} in our tests${isQuick ? "" : ", but will probably be slow here"}.`;
        let which = hasBetter ? "Our pick for this computer" : "The best one for this computer";
        if (!isQuick) return `${which}, but it could be slow here.`;
        let mistakes = isSmall && !hasBetter ? ", but makes more mistakes than ChatGPT" : "";
        return `${which}. It should answer quickly here${mistakes}.`;
      },
      isHere: "It's on this computer already.",
      tooSmall: "This computer is too small for his own one.",
      /** A program that has to be opened, because only it can run what somebody has there. */
      asleep: (program: string) => `Your AI in ${program}`,
      /** Some of what's there he can run himself. */
      asleepToo: (program: string) => `More in ${program}`,
      open: (program: string) =>
        program === "LM Studio"
          ? "Open LM Studio and start its server under “Developer”. Then he can use what you have there."
          : `Open ${program}. Then he can use what you have there.`,
      lookAgain: "Look again",
      get: "Get it",
      soFar,
      bytes: sizeOf,
      /** All of it is there, and he checks whether it's the right file. */
      almostReady: "Almost ready…",
      goesOn: "It goes on when you close this page.",
      stopGetting: "Stop",
      /** LM Link belongs to LM Studio. */
      linked: "With LM Link, another computer of yours can answer.",
      use: "Use it",
      now: "In use",
      /** Somebody else's file, and our server can't do anything with it. */
      cantRun: (name: string, program: string) =>
        `He can't run ${name} himself. ${program ? `Open ${program}, or take another one.` : "Take another one."}`,
      /** Below its name, once somebody uses one: what's true for exactly that one. */
      stays: "On your computer. Your words stay there.",
      unsure: "We can't tell whether your words stay here.",
      other: "Another one",
      slow: "This computer is slow for it. With another AI, he answers sooner.",
      delete: "Delete it",
      problems: {
        offline: "The download broke off. Is this computer online?",
        "no-room": "There isn't enough free space on this computer.",
        "no-memory":
          "This computer doesn't have enough free memory right now. Close a few programs and try it once more.",
        failed: "That didn't work. Try it once more.",
      },
    },
    other: {
      openRouter: "Hundreds of AIs with one account. You pay there for what you use.",
      signIn: "Sign in",
      byHand: "With an address and a key",
      address: "Its address",
      key: "Your key, if it needs one",
      isSaved: "It's in the keyring",
      next: "Next",
      model: "Which model?",
      use: "Use it",
      at: (host: string) => `at ${host}`,
      otherModel: "Another model",
    },
    /** For his first words. */
    after: (seconds: number) => `after ${seconds.toFixed(1)} seconds`,
    /** Only for an AI that we don't know. */
    testing: "He's still finding out whether it really does what it says…",
    tested: (right: number, all: number) =>
      right === all
        ? "In a small test, it did everything right."
        : right === all - 1
          ? `In a small test, it did ${right} of ${all} things right.`
          : `In a small test, it only did ${right} of ${all} things, although it said that it did all of them. Better take another one.`,
    /** The AIs that only know text need a computer that hears and speaks for them. */
    hearing: {
      small: {
        name: "Ears and a voice",
        says: "Your voice never leaves this computer.",
        trying: "He's trying out his voice…",
      },
      better: {
        name: "Better ears",
        says: "He understands more, from across the room and while others talk.",
        trying: "He's trying them on…",
      },
      get: "Get them",
      goesOn: "It goes on when you close this page.",
      stop: "Stop",
      works: (seconds: number) => `He answers after about ${seconds.toFixed(1)}\u00a0seconds.`,
      remove: "Delete",
      tooSlow: "He'd be too slow with them here, so he keeps the first ones.",
      tooWeak: "This computer is too slow to hear and speak for him.",
      /** Such as an old Mac with an Intel processor. */
      never:
        "Sorry, this computer can't hear and speak for him. That takes a Mac with an Apple chip or a PC with Linux.",
      instead: "With an API key from OpenAI, he doesn't need that.",
      again: "Try again",
      problems: {
        offline: "The download broke off. Is this computer online?",
        "no-room": "There isn't enough free space on this computer.",
        failed: "That didn't work. Try it once more.",
      },
    },
    /** What he sounds like, see `voices` in `state.ts`. */
    voices: {
      title: "Voice",
      his: (name: string) => `His voice: ${name}`,
      play: (name: string) => `Listen to ${name}`,
      stop: (name: string) => `Stop ${name}`,
      /** He says that when somebody listens to a voice. OpenAI's are files, so they have to be made again after a change. */
      sample: "Hi! This is how I sound. What can I do for you?",
      line: "It counts from the next conversation. All voices are made by a computer.",
      wrong: "That didn't work. Try it once more.",
      about: {
        own: "Your own voice",
        jonas: "Young man, relaxed",
        vera: "Woman, calm",
        marin: "Woman, OpenAI's usual one",
        cedar: "Man",
        juni: "Woman, made for German",
        nuri: "Woman, made for German",
        flitz: "Man, made for German",
        gleam: "Woman, American",
        meridian: "Man, American",
      },
    },
    /** Where people's words go. */
    words: "Your words",
    where: {
      chatgpt: { go: "They go to OpenAI as text.", line: hearsItself },
      google: { go: "They go to Google.", line: "We never get any of it." },
      claude: {
        go: "They go to Anthropic as text.",
        line: `${hearsItself} Anthropic doesn't train its AI with them.`,
      },
      mistral: { go: "They go to Mistral as text.", line: hearsItself },
      local: {
        go: "They stay at home.",
        line: "Only what he looks up on the internet leaves this computer.",
      },
      /** Before somebody has picked one, if some of them also use other computers. */
      either: {
        go: "They can stay at home.",
        line: "Some of these AIs may also use other computers, and then it says so.",
      },
      /** Local AI in a program that nobody of us knows. */
      unsure: {
        go: "We can't tell.",
        line: "Your AI answers on this computer, but it could send them on to another one, or to a cloud.",
      },
      openai: {
        go: "They go to OpenAI as sound.",
        line: "We never get any of it. OpenAI doesn't train its AI with them.",
      },
      otherKey: { go: "They go to that AI as text.", line: hearsItself },
      practice: { go: "They stay here.", line: "He doesn't understand them. He only beeps." },
    },
    /** The switches are called exactly like that there. */
    trains: {
      chatgpt:
        "OpenAI trains its AI with them until you switch off “Improve the model for everyone”.",
      mistral:
        "Mistral trains its AI with them until you switch off “Anonymous improvement data” under Privacy.",
    },
    notWithGoogle: "You've connected Google, and Google doesn't allow that with your data there.",
    maybeWithGoogle:
      "You've connected Google, and Google doesn't allow any AI to train with your data there. Please check whether yours does.",
    switchOff: "Switch it off",
    month: "This month",
    noExtra: "No extra cost.",
    covered: {
      plan: "Your plan covers it.",
      claude: "The credit from your plan covers it.",
    },
    /** OpenAI wants exactly these words for its link. */
    usage: "Manage usage",
    dollars: (amount: number) => dollars.format(amount),
    minutes: (minutes: number) =>
      minutes === 1 ? "for 1 minute of talking" : `for ${minutes} minutes of talking`,
    isMore: "At least. The rest isn't billed yet.",
    limit: (amount: number) => `He stops at $${amount}, so it never gets expensive by accident.`,
    isOver: (amount: number) => `You've reached $${amount}. He's back on the first of the month.`,
    free: "This costs nothing.",
    /** For any other AI. */
    depends: "That depends on your AI.",
    dependsLine: "What it costs is on its own page.",
    computer: "Your computer",
    computerLine: "He works for as long as it's running.",
  },
  trouble: {
    key: "Your AI didn't accept the key.",
    money: "Your AI has no credit left, or this month's limit is reached.",
    signedOut: "Please sign in to ChatGPT again.",
    planClosed: "ChatGPT doesn't let him in with this plan.",
    planLimit: "Your ChatGPT plan has reached its limit for now.",
    notHere: "He can't find your AI on this computer any more. Is its program running?",
    offline: "He couldn't reach your AI. Is this computer online?",
    contentFiltered: "OpenAI has stopped the conversation.",
    other: "That didn't work. Press him once more.",
    /** A service, such as Home Assistant. */
    serviceClosed: (name: string) => `${name} doesn't let him in any more.`,
    /** With an AI that only knows text, before this computer hears and speaks for him. */
    deaf: "He can't hear yet with this AI.",
    look: "Have a look",
  },
  refusals: {
    "not-allowed": "That isn't possible.",
    "unknown-boopler": "He isn't here any more.",
    "not-yet": "That doesn't work yet.",
    "key-shape": "That doesn't look like its key. Did you copy all of it?",
    "key-refused": "The key wasn't accepted. Did you copy all of it?",
    "key-no-credit": "The key works, but there's no credit left on it.",
    "key-missing": "He needs a key for that first.",
    "key-store": "The keyring of this computer is closed. Unlock it and try again.",
    "address-wrong": "There's no AI at this address. Most of them end with /v1.",
    elsewhere: "He only uses it at home, and this looks like another Wi-Fi.",
    "shortcut-door": "This one also moves a door or a lock, so it can't be on a press.",
    "shortcut-unseen":
      "He can't see what's in this one. It could open a door, so it can't be on a press.",
    "shortcut-gone": "That isn't there any more.",
    "shortcut-failed": "That didn't work. Try it once more.",
    "picture-format":
      "This computer can't open that kind of picture, such as HEIC from an iPhone. Save it as a JPEG and try again.",
    "picture-unreadable": "That isn't a picture, or it's damaged.",
    "picture-too-large": "That picture is too large.",
    offline: "There was no answer. Is this computer online?",
    failed: "That didn't work. Try it once more.",
  },
  settings: {
    careful: "How careful should he be?",
    carefulLevels: {
      careful: {
        name: "Careful",
        line: "He asks before he does something that's hard to undo. Doors stay shut until you allow them.",
      },
      relaxed: {
        name: "Relaxed",
        line: "He does what you clearly ask for, right away, also with doors. He only asks before he sends a message.",
      },
      "without-asking": {
        name: "Without asking",
        line: "He does whatever he understands. “Turn everything off” can then also mean the freezer, and unlock your front door.",
      },
    },
    carefulLine: "You can only change this here, not by voice.",
    carefulYes: "Yes, without asking",
    carefulNo: "Never mind",
    off: "He goes off by himself after",
    offSteps: { 15: "15 seconds", 30: "30 seconds", 60: "1 minute", 120: "2 minutes" },
    offLine: "That's how long he waits for somebody to say something.",
    quieter: "When you talk over him, he gets",
    quieterSteps: {
      0: "no quieter",
      6: "a little quieter",
      12: "clearly quieter",
      20: "a lot quieter",
    },
    language: "Language",
    look: "Look",
    looks: { computer: "Like the computer", light: "Light", dark: "Dark" },
    instructions: "What he should know",
    instructionsLine: "In your own words, such as “We don't eat meat” or “Keep it short”.",
    save: "Save",
    saved: "Saved.",
    ours: "What we tell him",
    nerds: "For nerds",
    version: "Version",
    address: "The Booplers connect to",
    folder: "Everything is in",
  },
};

export type Texts = typeof en;
