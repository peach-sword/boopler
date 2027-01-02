# The Boopler's software

One Bun program that every Boopler connects to, with its own page at <http://localhost:9000>. It holds their conversations, runs the
tools, and keeps names, colors and settings. The window (Electron) only shows that page.

It's the unified Boopler desktop program, superseding the older standalone companion CLI and setup window.

## Start it

From this folder, with Bun from `mise.toml`:

```sh
mise exec -- bun install --frozen-lockfile   # also once in the root of the repository, because ../shared gets its packages there
mise exec -- bun run start
```

Its page is on <http://localhost:9000>, and the Booplers connect on port 8443. `bun run start --help` lists the options. Everything is
in one folder that only its owner can read: `~/.config/boopler` on Linux, `~/Library/Application Support/Boopler` on the Mac.

While you change something, use `bun run dev` with ports and a folder of its own. It starts again after every change, and open pages load
themselves again. Only after a change in a `.css` file, you have to do that yourself:

```sh
mise exec -- bun run dev --port 9020 --booplers-port 8543 --folder ~/.cache/boopler-dev --only-this-computer
```

Without a real Boopler, `scripts/pretend.ts` stands in for a few of them and presses one after the other:

```sh
mise exec -- bun scripts/pretend.ts --folder ~/.cache/boopler-dev --booplers-port 8543
```

They only say "Practice question 1". With `--practice scripts/pretend.json` on the program, they ask real-looking questions, and he uses his
tools for some of them. All of it is made up.

## What is where

| Path                       | What it does                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------ |
| `main.ts`                  | The start command                                                                    |
| `program/actions.ts`       | Lets in only what the page could really have sent                                    |
| `program/program.ts`       | Puts everything together, and does what people ask for on the page                   |
| `program/booplers.ts`      | The list of Booplers: name, room, colors, and what each one does right now           |
| `program/watched.ts`       | A thin layer around the voice that tells what every ring shows                       |
| `program/from-google.ts`   | What came from Google, who has used it, and when it has to go                        |
| `program/own-pictures.ts`  | People's own pictures of the places where their Booplers are                         |
| `program/shortcut-tool.ts` | The same by voice: "When I press you twice, …"                                       |
| `program/shortcuts.ts`     | What people have put on two presses, three, and a long one                           |
| `program/said.ts`          | What people asked and what he did, only on this computer                             |
| `program/voice.ts`         | Opens the voice with its tools, its memory and the record of what it costs           |
| `program/keys.ts`          | The keys of people's AIs, in the keychain or the keyring                             |
| `program/text-ais.ts`      | The AIs that only know text, such as ChatGPT with somebody's plan                    |
| `program/text-voice.ts`    | Opens the voice for them, with the same tools                                        |
| `program/hearing.ts`       | What this computer downloads to hear and speak, and whether it's fast enough         |
| `program/local-ai.ts`      | The AIs on this computer: what somebody already has, and what he brings himself      |
| `program/other-ai.ts`      | Any other AI, through OpenRouter or with an address and a key                        |
| `program/certificates.ts`  | The certificate that every Boopler of this program trusts                            |
| `program/visitors.ts`      | Who may open the page: only the person whose computer this is                        |
| `app/state.ts`             | What the page shows, and what people can do on it. The program and the page share it |
| `app/server.ts`            | Serves the page, and tells every open one at once when something changes             |
| `app/actions/public/`      | The page itself, in Remix 3.5                                                        |
| `app/ui/public/`           | RemixCN's components in our shape, see [below](#how-the-page-is-built)               |
| `app/locales/`             | All texts in English and German                                                      |
| `build.ts`                 | Makes one file of the program and its page                                           |
| `window/`                  | The window (Electron) and the icon                                                   |
| `scripts/package.ts`       | The program and the window as people get them                                        |
| `scripts/pretend.ts`       | Stands in for a few Booplers                                                         |
| `scripts/voices.ts`        | Makes the short sounds of OpenAI's voices, which costs about a cent for each         |

## How the page is built

The page follows [RemixCN](https://remixcn.com), a library of components for Remix 3:

- **Elements stay elements.** A button is a `<button>`, and gets its look and its behavior through `mix`:
  `<button type="submit" mix={button()}>`. Only something with several parts, such as a room, is a component.
- **Everything styles itself** with `css()`, in the file where it is. What several files share is in `looks.ts`. Only the font, a small reset
  and our values for RemixCN's tokens (such as `--muted`) count for the whole page. They're in `app.css`.
- **Nobody hands things on.** Every part reads what it needs with `pageOf()` and tells the program what somebody did with `act()`. Whoever
  wants to go to another part of the window sends an event, `OpenEvent`.
- **Sizes are in `em`,** so everything grows a bit with the window.

Every control follows the same few rules:

- **What people can press, fill in or choose lies on a soft surface** (`--soft-sm` to `--soft-xl` in `app.css`), and there are no lines between things.
- **The main button is black, and every other one is soft:** `button()` and `button({ variant: "secondary" })`. It says what it does, with an icon in front of most
  words. Only what leads to another page is underlined.
- **A switch says whether something is on.** What begins something, such as "Connect", is a button.
- **What can't be undone asks once more,** right where somebody has clicked (`question.tsx`). What went wrong stands there, too, with a sign (`signs.tsx`).
- **A finger gets 44 pixels** (`byFinger`).

RemixCN's components are copies in `app/ui/public/`, as the library wants it. Whatever we changed in them says "Ours". The first command
adds one, and the second only shows what's new in one that we have:

```sh
mise exec -- bun x shadcn@4.23.0 add @remixcn/dialog
mise exec -- bun x shadcn@4.23.0 add @remixcn/switch --diff app/ui/public/components/ui/switch.tsx
```

The installer leaves out the license at the top of each file. Copy it from `https://remixcn.com/r/<name>.json`.

## The window and the packages

```sh
mise exec -- bun run package        # out/Boopler-linux-x64/, or out/Boopler-darwin-arm64/Boopler.app on a Mac
mise exec -- bun run install-here   # Linux: puts that into the app menu, only for you and without a password
mise exec -- bun run package-for-linux   # out/linux/ with a .deb for Ubuntu and Debian, and an .rpm for Fedora
```

- **The program is one file** with Bun and the page in it. Remix compiles what the browser gets only once somebody asks for it, and the
  compilers for that can't be part of one file. So `build.ts` lets Remix compile everything beforehand and puts the results in.
- **The window does as little as possible.** It opens the page, and makes sure that the program runs. If a newer window finds an older
  program, it starts the new one. Everything else is in the program, so the window can be swapped for something else.
- **The program runs in the background,** also without the window, because no Boopler works without it. `boopler background on` sets that
  up: a user service of systemd on Linux, a LaunchAgent on the Mac. It starts when you log in, and again if it ever crashes.
  `boopler background off` takes it away.
- **People on Ubuntu, Debian and Fedora get a `.deb` or an `.rpm`.** They open the file and click "Install". Then he's in `/opt/boopler`, for everybody
  on that computer. These packages do two things that a folder in somebody's home can't: they bring `avahi-publish` along, without which no
  Boopler finds the computer, and they let the window have its sandbox, without which Ubuntu 24.04 and newer don't start it.
- **An update is a newer package.** Whoever is logged in runs the new version right away. A program in `/opt` can't replace itself, so if our
  software ever looks for updates by itself, it can only tell people about them there.
- **Taking the package away** stops him and leaves nothing in the system. What belongs to the person stays: `~/.config/boopler` with the settings and
  the models, up to 15 GB with his own AI, `~/.config/Boopler` of the window, a switched-off `boopler.service`, and the keys in the keyring.
  Whoever wants the room back deletes the models on the page first.
- **What's missing for these packages until the launch:** a signature and a page with their sums, because today nobody can tell whether a file is
  really from us. Something that tells people about a newer one. Packages for ARM, which only a Linux computer with ARM can make (GitHub has
  some). And a try on a real desktop, because so far they've only run in containers.
- **On a Mac,** the package has a signature that comes from nobody. So people have to allow the first start themselves (System Settings,
  Privacy & Security). A real signature needs a paid Apple account, and we don't have one yet.
- **On a Mac, there are three small programs** beside the first one: `Boopler Calendar.app`, `Boopler Reminders.app`, and `Boopler Messages.app`.
  The Mac only lets a program at the calendars, the reminders, or Messages that says what for. `bun run package` compiles them, so it needs
  the Xcode Command Line Tools (`xcode-select --install`).
- **His voice is a small program of its own,** `boopler-speech`, for the AIs that only know text. `bun run package` compiles it with the Rust that
  mise brings, and that takes about two minutes the first time. [`shared/computer-voice/`](../shared/computer-voice/README.md) says why.
- **Which Linux:** Ubuntu 22.04, Debian 12 and Fedora 39, and everything newer. On 29 December 2026, we installed, started and took away the `.deb` and
  the `.rpm` in containers with these three (x64), and the `.deb` with Ubuntu 24.04 and Debian 13 (ARM). Everything ran: the program, its service, the
  keyring, the window with its sandbox, hearing and his voice. The service, the keyring and an update need a real login, so for all five, that's from
  their ARM versions. For Ubuntu 26.04 and Fedora 45, we've only checked that everything they need is there.
- **Memory:** about 330 MB for the window while it's open and nothing after that, and 65 to 75 MB for the program. Once
  somebody has added a device with a code, a second process comes with it, with about 225 MB.
- The icon comes from `window/icon.svg`. After a change, run `bun scripts/icons.ts`.

## Shortcuts

One press always talks to his AI. On two presses, three, and a long one, people can put something of their own, under "Shortcuts" below his name. He
only says what was pressed, and hears whether it worked ([section 17 of the protocol](../protocol/puck-protocol-v3.md#17-two-presses-three-and-a-long-one)).

- **What's possible comes fresh from the connections** ([`on-press.ts`](../shared/connections/on-press.ts)), each time that somebody opens the page or
  presses him. It's saved with its name and its room in `booplers.json`, and goes when he's removed. After a new name in Home Assistant, people pick it once more.
- **It goes the same way as an order by voice,** only without anybody's words and without a yes. So whatever needs one of them doesn't happen. Doors, locks,
  heating and machines aren't in the list at any level of "How careful should he be?". Blinds follow that level.
- **A scene or a script with a door in it can't be on a press,** at no level, and neither can one that he can't look into. By voice, he starts all of them
  from "Relaxed" on, but a cushion can press, too. He looks into it when somebody picks it, and again with each press, because people change them.
- **"On or off" counts for everything on that press together.** If one of the lamps is on, all of them go off. Blinds count by themselves.
- **"Fixed prompt"** opens a conversation that begins with the prompt, up to 1,000 characters. He doesn't read it out. He answers, or asks back if the prompt
  says so, and it goes on like any other. Nobody can try that on the page, because only a press opens his microphone.
- **His ring counts the presses,** and the picture of him on the page does the same (`program/pressed.ts`): a third of his lights, two thirds, all of them. The
  rules are in [the protocol](../protocol/puck-protocol-v3.md#the-ring-counts), and the real one doesn't do it yet.

- **By voice:** "When I press you twice, turn off the living room lights." He saves it, does nothing of it now, and repeats it in one sentence. If something is on that press
  already, he asks first. Before the small AI says what to save, it writes down when the user wants it and what it is. Without these two fields, a "turn off the
  heating" became a question for the AI in 5 of 20 tries, and "I pressed you twice by accident, turn off the lamp" was saved in 5 of 20.

Measured on 2 January 2027 with `gpt-6-luna`, behind the live voice and as the only AI, in English and German: 543 of 544 tries were right, and nothing was ever switched by mistake. That's 34
different wishes, 16 times each: 17 to save something, 6 that can't be on a press, 6 for right now, and replacing, taking off and asking what's on it. In the one wrong try, he said that
he can't. With the real live voice, 6 of 6 spoken conversations were right. **Before you change these words, try all of them again.** With "machine" among what can't be on a press, he refused a
coffee machine in 5 of 8 German tries. Since "Fixed prompt" has its name, 152 of 152 tries were right: each of the 34 wishes four times, and a fixed prompt word for word 16 times.

The prompts themselves, with the real live voice: in 3 of 3 tries he asked back first, went on with the answer, and read nothing out. **What he can't do is work with files on this
computer.** "Review my PR with the skill in `~/dev/skills`" gets his question, and then "I can't access that".

`program/shortcuts-check.ts` tries all of it with two Booplers and a made-up home.

## New programs for the Booplers

The program can offer them one, over the same encrypted connection as everything else ([`shared/updates`](../shared/updates/README.md)). There's
no key for them yet, so it asks nobody and offers nothing. `--made-up-updates` tries it out.

## Who may open the page

The program answers only on this computer (`127.0.0.1` and `::1`). It also checks that the address in the browser is its own, that a change
comes from its own page and not from another website, and that the visitor is the same user of this computer. A saved key never goes back to
the page.

## Adding a Boopler

The program announces itself in the home network (`_boopler._tcp`). "Add a Boopler" waits for a press, and the one that gets pressed is
added. How that works and what's told to him is in [`../protocol/puck-protocol-v3.md`](../protocol/puck-protocol-v3.md), and the code in
[`../shared/adding/`](../shared/adding/). To try the interface without a real Boopler, use `scripts/pretend.ts` as shown under [Start it](#start-it).

A new one is only saved once somebody has picked his room or the picture that looks like him, or has closed the question. Nobody at the page for two minutes is like closing it. Until then, he's only
in the program's memory. So if the program starts again in the middle of the question, he's new again, and nobody else's stays on the list by accident.

**Whoever removes him on the page makes him forget everything, so somebody can sell him.** The program forgets his name, his colors, his picture, what people have asked him, and what
he remembers. He forgets his home and the Wi-Fi. Only he can do that, so he has to hear it. He erases everything first and says so afterwards, so **"He's forgotten everything." on the page means that it's done:**

- **If he's awake,** he hears it at once, by himself.
- **If he sleeps,** the page asks to press him once. That also works weeks later. Until then, the program only keeps the fingerprint of his secret (`leaving` in `booplers.json`).
- **If his program is older than this,** he's only new again and can't say more. Then the page says: "But he may still know your Wi-Fi."
- **If somebody clicks "Add a Boopler" before that,** he keeps the Wi-Fi and is back with the same press. That's over ten seconds after the page was closed, or after ten minutes without a press.
- **If somebody removes two of them,** each one has a card of its own with his name on it. A page only shows the one whose room was open there.
- **If the computer is gone,** his button makes him new. In the stand-in, that's the key H.

## His rooms

Every Boopler hangs in one of eight white rooms, by day or in the evening, as the computer looks. The pictures are in
[`../shared/rooms/`](../shared/rooms/README.md), where the phone's app can take them, too.

The only color in there is the light of his ring. It follows him: dark while nobody talks to him, peach while he connects or thinks, and
green while he listens (`ringOf()` in `looks.ts`).

## People's own picture

Under "Where is he?", people can also give him a picture of their own, such as a photo of the place where he really is. They click the
last tile, or drop a picture anywhere on his room. Then they drag and zoom it until he's in the right spot.

- **It stays on this computer,** in `boopler-pictures/` in the program's folder. It goes as soon as he's removed or somebody gives him another
  one. Once somebody picks a room instead, it's still offered for a week. The program only deletes files that it has made itself, whatever
  else is in there.
- **The program makes it smaller** (2880 pixels at most), turns it the right way up, and leaves out everything that isn't the picture,
  such as the place and the camera.
- **An iPhone's photos (HEIC)** work on every Mac. On Linux, they need `heif-dec`, which comes with libheif. Without it, the page says
  so, and asks for a JPEG.
- **He stays in front of the same spot in every window.** The program keeps that spot and a zoom, no pixels. The styles in `looks.ts`
  (`scenery`) and the numbers in `spot.ts` have to come to the same result.
- **His light falls on it, too,** as a soft pool on the wall around him, because nobody knows what else is there.
- **One can read everything on any picture.** The plate is less clear there, and in the evening a bright picture gets darker by itself.

## His AI knows in which room he is

"Turn on the light" means the light in his room, and a room that somebody names always wins. His AI hears his room with every wish, so a move
counts at once. It hears it in English and in German, because a lamp or a speaker can have either name. It also hears what people call him. The
words are in [`../shared/v3-words.ts`](../shared/v3-words.ts), next to `Place`.

- **Only a room that somebody has picked counts.** A new one gets the first room that's still free, and that's a guess. `isRoomPicked` says which it
  is. Until somebody has clicked, "Where is he?" has no answer on the page, and his AI hears nothing about it.
- **Files from before 29 December 2026 don't say who picked it.** There, a room counts as picked if it isn't the one that he'd have got by himself.

Measured on 29 December 2026 with `gpt-6-luna`, 20 times each. He's in the bathroom, and in the last row in the kitchen:

| What somebody says                      | Without the room                                | With it       |
| --------------------------------------- | ----------------------------------------------- | ------------- |
| "Mach das Licht an.", lamps with a code | Every lamp in the home, 20 times                | 20 were right |
| "Mach das Licht an.", Home Assistant    | He asked 9 times, and took wrong rooms 11 times | 20 were right |
| "Spiel SRF 1.", Sonos                   | In the kitchen, 20 times                        | 20 were right |
| "Mach das Licht im Bad an.", both homes | Not tried                                       | 40 were right |

Nineteen other wishes, five times each, were right in 88 of 95 tries: other names, "all lights", music that plays in another room, and a room without a
lamp or a speaker. In a hallway without a speaker, "Spiel SRF 1" plays in another room, and he says in which one. In English, he asks first.

**Before you change these words, try all of them again.** A small AI notices every word. With "unless they name another one or say all", "Mach alle
Lichter aus" only turned off those in the kitchen, 8 of 8 times.

## His AI knows how full his battery is

"How full is your battery?" has an answer with every AI, also with one that only knows text. It hears that together with his room, for example "Your
battery is about 82 percent full. Only mention it when somebody asks."

- **While he charges, there's no number.** He leaves it out, because it would be too high. Then the page says "Charging", and his AI says that it
  doesn't know how full he is.
- **If he can't measure it, his AI hears that as well.** When nobody told it anything, the local AI said in 3 of 20 tries that he has no battery.

Tried on 29 December 2026, in English and in German: all 15 spoken conversations were right, 48 of 48 written ones with `gpt-6-luna`, and 23 of 24 with
the local AI. In "How are you?" nobody heard about a battery that's nearly empty.

## Connections

Home Assistant, Sonos, Shelly, Todoist, Notion, the Mac's calendar, Reminders, and Messages, and anything else that speaks MCP. The module is
[`../shared/connections/`](../shared/connections/), and its README says how to try it with a made-up Home Assistant. After the sign-in, the
browser comes back to `/connected`.

**"Add a device"** is for lamps, vacuums and others with a pairing code on them. They need an optional device bridge server
(`../devices/` when present in the checkout). Without that optional package, the row is hidden and all other connections (Shelly, LG TV,
Home Assistant, Sonos, Google, MCP, and macOS apps) work normally.

The camera is only on while the page shows the place for it, see [`camera.tsx`](app/actions/public/camera.tsx). It ends as soon as the code is
read, or when somebody presses "Never mind", goes to another part of the window, or to another tab. Our own window refuses everything that a
page can ask for, and makes one exception: the camera, without its microphone, for our page, and only during this step. On a Mac, a package with
a real signature also needs the entitlement `com.apple.security.device.camera`.

On a Mac, he can also use the calendars that the Mac already knows. To see that page on any computer, give the program a made-up calendar:

```sh
echo '{ "access": "not-asked", "click": "full", "clickMs": 2000, "appointments": [] }' > ~/.cache/boopler-calendar.json
mise exec -- bun run dev --port 9020 --booplers-port 8543 --folder ~/.cache/boopler-dev --only-this-computer --calendar ~/.cache/boopler-calendar.json
```

With `"click": "refused"`, somebody says no when the Mac asks. Made-up lists and a made-up Messages work the same way, with
`--reminders <file>` and `--messages <file>`. What they need in the file is in
[`mac-reminders/stand-in.ts`](../shared/connections/mac-reminders/stand-in.ts) and
[`mac-messages/stand-in.ts`](../shared/connections/mac-messages/stand-in.ts), and what he did is there afterwards.

Google Calendar and Gmail say "Not yet" until the program has our own app at Google. [This guide](../shared/connections/GOOGLE.md) says how to
make it. To click through all of it without an account, start the program with `--made-up-google`. For Sonos, there's `--made-up-sonos`, and
[a file of its own](../shared/connections/SONOS.md) with the rules that Sonos has for us. For Shelly, there's
[one, too](../shared/connections/SHELLY.md), with a made-up home to try it.

**Nothing from these two goes to an AI that may train,** because
[Google forbids that](https://developers.google.com/workspace/workspace-api-user-data-developer-policy#limited-use). ChatGPT and Mistral train
with what people say until they switch that off there. Nobody knows it about an address that somebody types in. And no program can see that
switch. So the page asks for one click, "It's off", once for each account. Before that, he looks nothing up there and says what's missing
(`notWhileItTrains` in `program/from-google.ts`). It counts for every order of steps, such as another AI after the calendar. Claude, OpenRouter,
an API key from OpenAI and an AI at home don't train, so nobody gets asked.

Once somebody disconnects one of these two, nothing that came from it may stay. That's in
[Google's terms](https://workspace.google.com/terms/ai-tools/), number 2 d. So every Boopler that has used it forgets what he has heard, said
and remembered since his first time, and the page asks before that. Whatever is older stays. The others keep everything, and so does everybody
after any other service.

The rule also counts if somebody takes the access away at Google itself. Google doesn't tell us that. Once a day, the program asks whether it
still lets him in. If not, he doesn't use anything from there any more, and deletes it within ten minutes, as soon as nobody talks to him. If
he's talking to somebody right then, he still says why it doesn't work, and ends the conversation.

A new password can look the same, and then people lose what he knew from there. With two weeks, they could allow it again before that. Google has
to agree to that in writing first ([`GOOGLE.md`](../shared/connections/GOOGLE.md)). Then `forgetsAfterMs` in `program/from-google.ts` can be 14
days, and the page says with the day when he forgets it.

## The AI he runs on

People pick it on the page "Runs on". OpenAI's live voice hears and speaks by itself. All others only know text, also the ones on somebody's own computer, so this computer
hears and speaks for them. [`shared/text-ais/`](../shared/text-ais/README.md) talks to them, and
[`shared/computer-voice/`](../shared/computer-voice/README.md) does the rest. The tools, the light and the goodbye are the same with every AI. But
what he remembers with one of them, he never tells another one. Only the local ones share it, and only those that are sure to run on this computer.

For that, a computer needs about 500 MB once. The page offers it below the AI, with one button. After the download, he says a sentence that nobody
hears, and finds out how fast this computer is. If it's strong enough, a second row offers better ears, another 1.2 GB. He understands more with
them, from across the room and while others talk. Everything lies in `models/` in the profile folder, and the page can delete it again. Until
it's there, he has the practice voice, and the page says why.

**His voice** is the last row below the AI (`voices.tsx`), because every kind of AI has other ones: OpenAI makes its own, and this computer has some
for all the others. The lists are `voices` in `app/state.ts`, and the first one of each counts until somebody picks another. One choice is kept
for each kind, for all Booplers together, and it counts from the next conversation. People can listen to each one before. This computer says the
sentence itself, and OpenAI's are files that `scripts/voices.ts` has made once, so that nobody pays for a click.

- **In a checkout,** compile his voice once with `mise exec -- bun ../shared/computer-voice/program/build.ts`. Without it, nobody can pick these AIs.
- **To click through it without any account,** start the program with `--made-up-ais`. It prints the key that they take. `--made-up-computer` says what local AI there
  is: `full` has a lot of it, `empty` has none, and on `slow`, the large one would be slow.
- **Local AI** can be a program that somebody has open, a file that they've downloaded with one, or a model that he gets for them. He suggests one of them, and that
  one lies on a plate (`local-ai.tsx`). What he's found out about each one is in `local-ai.json` in the profile folder.
- **What counts lies on a plate, and a plate lies in a tray** (`plate.tsx`): a name with its size, a sentence, one button, and a bar while it's loading. The tray is the soft
  surface of its row, because on the white sheet alone, one would hardly see a plate. All AIs on "Runs on" look like that, also a sign-in and the steps for a key. One quiet line stands above the plate (`AbovePlate`), and
  what else there is stands below it (`TrayRow`, `TrayOpener`).
- **If something else keeps the computer busy** and he gets slow, he looks for a better place once nobody talks to him, at most once an hour.

## How careful he is

Under Settings, people can pick how careful he is before he does something hard to undo: "Careful" (at first), "Relaxed", or "Without asking". The levels and which checks each one leaves out live in [`../shared/connections/how-careful.ts`](../shared/connections/how-careful.ts). Only a click on the page changes it, never voice or his AI, and "Without asking" asks for a second click. The question stays hidden on the page until the checks for home, appointments, and messages read the level.

## His light

`light.tsx`, `light-ring.ts` and the pictures in `puck/` render the ring light around the Boopler.

## Practice voice

Without a key, he runs on the practice voice. It works on this computer, only beeps, and costs nothing. Everything except the AI is real:
the connection, the light, the list of what was said, and the settings.
