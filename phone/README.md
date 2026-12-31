# The native part of the phone's app

A small app for the iPhone that shows [the page](../boopler/phone/README.md), and does for it what a page can't: Apple's sheet that finds a new Boopler, Bluetooth, the sound that he checks, the keychain, and what somebody has copied. Everything that people see is on the page, so start there if you want to change something about that.

**State, 29 December 2026:** it's written, and Xcode 27.3 compiles it without a warning. Nobody has run it on a phone yet. Android doesn't have its part yet.

| File                                           | What it does                                                                                                                |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| [`src/app.tsx`](src/app.tsx)                   | Shows the page, and nothing else                                                                                            |
| [`src/phone.ts`](src/phone.ts)                 | What the page asks for: key, keychain, copied text                                                                          |
| [`src/air.ts`](src/air.ts)                     | The app's side of the module below                                                                                          |
| [`modules/boopler-air/`](modules/boopler-air/) | Apple's [AccessorySetupKit](https://developer.apple.com/documentation/accessorysetupkit), Bluetooth and the sound, in Swift |
| [`icon/`](icon/)                               | The icon by day and in the evening. After a change: `rsvg-convert -w 1024 -h 1024 light.svg -o light.png`                   |

**It needs iOS 18,** because Apple's sheet does. With the sheet, the app never asks whether it may use Bluetooth, and it only ever sees the Boopler that somebody has tapped on.

## Build it

On a Mac with Xcode. The page uses packages from two other places, so a new checkout needs three installs:

```sh
mise exec -- bun install --frozen-lockfile                         # in the repository root
(cd boopler && mise exec -- bun install --frozen-lockfile)
cd phone
mise exec -- bun install --frozen-lockfile
mise exec -- bun run page                                          # packs the page into assets/page.html
mise exec -- bun x expo prebuild --platform ios --clean --no-install
(cd ios && pod install)
```

Then open `ios/Boopler.xcworkspace`, or for the simulator without signing:

```sh
xcodebuild -workspace ios/Boopler.xcworkspace -scheme Boopler -sdk iphonesimulator -configuration Release -derivedDataPath <a folder> CODE_SIGNING_ALLOWED=NO
```

**To try it with [a computer that plays him](../boopler/phone/README.md#with-a-real-phone),** write `EXPO_PUBLIC_PRACTICE=1` into `.env.local` before the build. Then "Paste" gives a made-up key, and the app takes it. The phone also stays awake while the app is open. The computer talks with a key of its own.

**The simulator has no Bluetooth.** It shows the page up to "Press your Boopler". For everything after that, it takes a real iPhone, and a Boopler or a computer that plays him.

## What to look at on the first real iPhone

- **Is "Press your Boopler" still readable above Apple's sheet?** It comes up at once and waits for him, for two minutes.
- **What does the sheet say,** also in German? Our page says "Then tap on “Set Up”". After that, the sheet should ask people to go on in the app.
- **Does he show up in the sheet again after he was made new?** The app takes him off Apple's list before each search, because the sheet only shows those that the app doesn't know yet.
- **Does Apple ask anything when the app does that?**
- **Does anything ask about pairing?** It never should.
- **What does iOS ask when somebody taps on "Paste"?** It wants a yes before an app may read what was copied somewhere else.
- **Does the keyboard push the page up,** and is everything still visible above it?
- **How long does it take** until he shows up in the sheet?
- **Is the sound loud enough** with the mute switch on, and at which volume does he stop hearing it?
- **What happens with headphones?** The page should say that he can't hear them, and iOS should never ask for the microphone.
