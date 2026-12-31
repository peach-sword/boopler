# The app for the phone

It sets up a Boopler who works without a computer: it gives him his key, the Wi-Fi and everything he has to know. After that he doesn't need it any more.

**State, 29 December 2026:** the whole first setup works in a browser, with a Boopler on the screen. [The native app around it](../../phone/README.md) is written for the iPhone, but nobody has run it on one yet. So nobody has set up a real Boopler either.

![The six steps, in English by day and in German in the evening: his key, the press, which one looks like him, the Wi-Fi, his room, and at home in the kitchen](overview.webp)

## Try it

In `software/boopler`:

```sh
mise exec -- bun phone/practice/serve.ts
```

Then open http://localhost:24890. On the left is the phone, and on the right the Boopler. Press him when the phone says so. There are five switches for what may go wrong. He can also fall asleep, and meet a new phone of yours or somebody else's.

**Nothing in there is real:** no Bluetooth, no Wi-Fi, no OpenAI. "Paste" puts in a made-up key. But the encryption, the sound, the pictures, the messages and the package are the ones that a real one gets. He only goes on if he finds the right sound in what the phone plays.

### With a real phone

A Linux computer with a Bluetooth stand-in can play the Boopler over Bluetooth, using its microphone as his ear and keeping nothing of what it hears.

**Nobody has done that with a real phone yet.** What has been tried: both sides over Bluetooth on one computer, with two virtual adapters in a small virtual machine. The whole setup worked, with large packets and with the small ones of an iPhone, also with a wrong password and with one who falls asleep in the middle. One of the two also had a battery characteristic that only paired devices may read; a real Boopler never asks for that, so an iPhone never prompts to pair.

## How it's made

**The app is a page inside a small native app.** The page has the same parts as the software's page: his picture with the light, the rooms, the texts. So both look the same without anybody drawing him twice, and a browser shows exactly what the phone shows. The native part only does what a page can't: Bluetooth, the phone's keychain, a sound that also comes with the mute switch on, and what somebody has copied. Only short texts go back and forth between the two ([`bridge.ts`](bridge.ts)).

| File                       | What it does                                                                                                         |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| [`state.ts`](state.ts)     | What the page shows, and what people can do                                                                          |
| [`program.ts`](program.ts) | The way from "Add a Boopler" to his first conversation, and what stays on the phone                                  |
| [`meet.ts`](meet.ts)       | The first seconds: encryption, and the sound until he has heard it. The rules for that are in [`boop/`](../../boop/) |
| [`bridge.ts`](bridge.ts)   | Both ends of what the page and the phone tell each other                                                             |
| [`air.ts`](air.ts)         | His addresses over Bluetooth                                                                                         |
| [`build.ts`](build.ts)     | Packs the whole page into one file for the native app                                                                |
| [`page/`](page/)           | What people see                                                                                                      |
| [`locales/`](locales/)     | The texts in English and German. What the software's page says as well comes from there                              |
| [`practice/`](practice/)   | The Boopler on the screen, and a phone around the page                                                               |

**What he gets and when he takes it** is in [`shared/alone/`](../../shared/alone/README.md#how-he-gets-it).

**What stays on the phone:** the OpenAI key, the Wi-Fi with its password, and the fingerprints of all keys that one of them may still have. All of it belongs into the phone's keychain and nowhere else.

## Will Apple and Google take it?

**We think so, and only their reviews can say it for sure.** Both have rules against apps that only show a website. Ours has no website behind it: the page is inside the app, and it does something that no page can do. Looked up on 29 December 2026:

| Rule                                          | What it says                                                                                                                                                                                                                                                             | What that means for us                                                                                                               |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| [Apple 4.2][apple], what an app has to be     | "Your app should include features, content, and UI that elevate it beyond a repackaged website."                                                                                                                                                                         | Finding him with Apple's own sheet, Bluetooth, the keychain and the sound are native                                                 |
| [Apple 2.5.2][apple], nothing from outside    | Apps should be "self-contained in their bundles" and may not "download, install, or execute code which introduces or changes features or functionality of the app"                                                                                                       | **The page may never come from our server.** A new one only comes with a new version in the store                                    |
| [Apple, before you submit][apple]             | They want full access to the app, "plus any other hardware or resources that might be needed to review your app". Instead of an account, there may be "a built-in demo mode […] with prior approval by Apple" that "exhibits your app's full features and functionality" | The practice goes into the app, and we ask them about it before we submit. If they want to see a real one, we send them a Boopler    |
| [Google, spam][google-spam]                   | No apps whose primary purpose is to "provide a webview of a website without permission from the website owner or administrator"                                                                                                                                          | It's our own page, and there's no website                                                                                            |
| [Google, functionality][google-functionality] | "We do not allow apps that only have limited functionality and content."                                                                                                                                                                                                 | The same as Apple's 4.2                                                                                                              |
| [Google, abuse][google-abuse]                 | No "webview with added JavaScript Interface that loads untrusted web content"                                                                                                                                                                                            | It only shows the page that it has inside. That page can't load or send anything by itself, see the policy in [`build.ts`](build.ts) |

**Others do the same.** [Home Assistant's app](https://apps.apple.com/ch/app/home-assistant/id1099568401) shows its interface [in a web view](https://github.com/home-assistant/iOS/tree/main/Sources/App/Frontend/WebView), and [Hotwire Native](https://native.hotwired.dev/) is made for such apps.

**So we need for the reviews:** the practice inside the app, a short film of a setup with a real Boopler, and notes that say what the app does. It also has to feel like an app: nothing that one can select or zoom by accident.

[apple]: https://developer.apple.com/app-store/review/guidelines/
[apple-encryption]: https://developer.apple.com/help/app-store-connect/reference/export-compliance-documentation-for-encryption/
[decree]: https://www.arcep.fr/fileadmin/reprise/textes/decrets/d2007-663.pdf
[anssi]: https://cyber.gouv.fr/reglementation/reglementation-identite-confiance-numerique/controles-reglementaires-cryptographie/controle-moyen-de-cryptologie/faq-demande-dautorisation/
[google-spam]: https://support.google.com/googleplay/android-developer/answer/9899034
[google-functionality]: https://support.google.com/googleplay/android-developer/answer/9898783
[google-abuse]: https://support.google.com/googleplay/android-developer/answer/9888379

## What has to come before customers get it

- **The native app on a real iPhone,** and its Android part.
- **The check of his own device key.** Without it, somebody nearby with a loudspeaker at exactly the right moment could get the Wi-Fi password. The firmware doesn't have it either.
- **Somebody who knows encryption** has to look at the agreement in [`boop/`](../../boop/README.md). Only automatic reviews have done that so far.
- **Apple's question about encryption,** before the first upload. The app has none of its own: the page only calls what every phone has built in ([`crypto.ts`](../../boop/crypto.ts)). By [Apple's table][apple-encryption], that needs no paper. With a library of our own, the French App Store would want a declaration to the authorities there, [at least a month before][decree] and with an [extract from the company register][anssi]. So please don't bring one in. Somebody who knows these rules still has to confirm that. Until then, `ITSAppUsesNonExemptEncryption` is missing in [`app.json`](../../phone/app.json) on purpose, and App Store Connect asks.
- **A way for people who don't see his ring.** "Which one looks like him?" only works with eyes. In the practice, a screen reader says what his ring shows, but a real one is silent about it. He has a loudspeaker, so he could play as many short notes as quarters are lit.
- **The way without a sound,** if he doesn't hear the phone at all: five pictures and some presses. `boop/` can do it already, the page doesn't have it yet.
- **The router's button (WPS),** so that nobody has to type the password. The messages don't have it yet.
- **If the connection breaks in the very last moment,** he may have everything while the phone says that he's gone. Pressing him then begins a conversation. The app should notice that.
- **Changes later,** such as another room or another Wi-Fi, and "I lost him".
