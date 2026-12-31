# What a Boopler gets to work without a computer

One text that tells him everything he needs for a conversation with OpenAI: what to say at the start, and what to do when OpenAI hands him a job. The phone app or our software makes it, and he keeps it in his flash. His OpenAI key and the sign-ins come by themselves, so nothing secret is in here.

**The idea: he understands as little as possible.** He passes the start on, fills in a few values, and sends one request for each job. Everything clever is in the text, so it can change without new firmware.

| File                | What it does                                                                                                                                       |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `package.ts`        | Makes it (`makePackage`) and reads it (`readPackage`)                                                                                              |
| `start.ts`          | The first message of every conversation: his words, his notes, his tools. The words themselves are in `../live-words.ts`, shared with the software |
| `skills.ts`         | What he can do: timers, notes, saying goodbye, and services on the internet                                                                        |
| `home-assistant.ts` | The same for everything at home, see [Home Assistant](#home-assistant)                                                                             |
| `connect-home.ts`   | What the app does in Home Assistant, when people connect and disconnect him                                                                        |
| `ask-home.ts`       | His half of the encrypted way to it. The firmware follows the same steps                                                                           |
| `secretbox.ts`      | The encryption for it, only for the stand-in. The firmware takes libsodium                                                                         |
| `recipes.ts`        | How he reads a recipe, and what he refuses                                                                                                         |
| `fill.ts`           | How he makes a request from it. The only place where his key and the sign-ins go into one                                                          |
| `clock.ts`          | The clock at home for the next ten years                                                                                                           |
| `parts.ts`          | The form of the text                                                                                                                               |
| `check.ts`          | The check, offline: `mise exec -- bun shared/alone/check.ts`                                                                                       |
| `handover.ts`       | The messages with which the app gives him everything, see [How he gets it](#how-he-gets-it)                                                        |
| `take.ts`           | His half of them. The firmware follows the same rules                                                                                              |
| `give.ts`           | The app's half                                                                                                                                     |
| `handover-check.ts` | Both halves against each other, offline                                                                                                            |

The app uses these files, too, so they import nothing from Bun or Node. Only the check does.

## The form

```
boopler 1
clock - 383
[[0,3600],[1806195600,7200], …]
start - 5210
{"type":"session.start", …}
recipe home-assistant 1892
{"kind":"home-assistant", …}
tool change_at_home 14
home-assistant
end
```

Every part has a line with its kind, its name and its length in bytes. Then comes the part itself and a line break. A name of `-` means that there's only one. So he can jump from line to line, and only keeps what he needs right now.

| Kind          | What it is                                                                                                                        |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `clock`       | From when on, in seconds since 1970, and how many seconds the clock at home is ahead of UTC. He takes the last one that has begun |
| `start`       | The first message to OpenAI. He sends it in pieces of about 1 KB, straight from the flash                                         |
| `certificate` | The certificate of something at home that has one of its own. For the recipe with the same name, he trusts only this one          |
| `recipe`      | What he does. Every tool of a service shares one                                                                                  |
| `tool`        | The name that OpenAI calls, and the recipe it belongs to                                                                          |

**At most 32 KB in all.** A home with 128 devices and four services takes 21.

## What he does

| `kind`           | What he does                                                                                                                                                           |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `request`        | Sends one request with `https`. `takes` says what OpenAI gets of the answer: its `beginning` (4 KB), or the `last-text`, the value of the last `"text"` in it          |
| `pass-on`        | Passes a whole task on to OpenAI's normal interface, for a service that speaks MCP at `server`. He writes this request himself, see [below](#a-task-that-he-passes-on) |
| `home-assistant` | Switches something at home or looks how it is, encrypted, also without a certificate. See [below](#home-assistant)                                                     |
| `timer`          | Counts the `seconds` himself and beeps, also without Wi-Fi                                                                                                             |
| `note`           | Keeps the `note`. With `instead_of`, it replaces the one with this number, and an empty one deletes it. A number that he doesn't have means a new note                 |
| `end`            | Goes off once his voice has said goodbye                                                                                                                               |

Three of them, as they stand in a package. `timer`, `note` and `end` have nothing but their `kind`.

```
{"kind":"request","method":"POST","address":"https://calendar.example/mcp",
 "headers":{"content-type":"application/json","authorization":"Bearer {{sign-in}}"},
 "body":"{\"method\":\"tools/call\",\"params\":{\"name\":\"{{name}}\",\"arguments\":{{arguments}}}}","takes":"beginning"}

{"kind":"pass-on","server":"https://mcp.notion.com/mcp","hasSignIn":true,
 "model":"gpt-6-luna","effort":"low","instructions":"Do the task with the tools. …"}

{"kind":"home-assistant","address":"http://homeassistant.local:8123/api/webhook/dce10aad…",
 "tools":{"change_at_home":{"script":"boopler_k3f9",
                            "number":"{{ [(as_timestamp(now()) * 1000000) | int, states('counter.boopler_k3f9') | int(0) + 1] | max }}",
                            "asks":"{% set c = states('counter.boopler_k3f9') …"},
          "look_at_home":{"asks":"{% for e in call.entity_id %}{{ e }}: {{ states(e) }} …"}}}
```

`method` is `GET`, `POST`, `PUT`, `PATCH` or `DELETE`. Only `body` may be missing.

He puts these values in, and nothing else. A mark is `{{`, then anything without curly brackets, then `}}`. What he puts in is never searched for marks again.

| Mark                    | Where                      | What                                                                                                                                      |
| ----------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `{{time}}`              | the start                  | Such as "Monday, 28 December 2026 at 21:29"                                                                                               |
| `{{battery}}`           | the start                  | How full it is: "about 82 percent full", "charging right now, so its level isn't known", or "at a level that can't be measured right now" |
| `{{notes}}`             | the start                  | His notes, one per line and with numbers. "None yet" if there aren't any. Otherwise he looks for some, and that takes 12 s                |
| `{{name}}`              | a header or a body         | The tool                                                                                                                                  |
| `{{arguments}}`         | a body                     | Its values as OpenAI sends them                                                                                                           |
| `{{arguments as text}}` | a body                     | The same as one JSON string                                                                                                               |
| `{{argument light}}`    | an address, after the host | One of the values, with everything escaped that could lead the address somewhere else                                                     |
| `{{sign-in}}`           | a header                   | What he keeps for the service with the recipe's name. If it's missing, he sends nothing                                                   |

In the start, all three values have to be made safe for JSON. A mark can be in there more than once. **Every program of his has to know `{{time}}` and `{{notes}}`.** `{{battery}}` is newer, so an older program gets [a package without it](#how-he-gets-it).

**What people or other services write never counts as a mark,** such as a lamp called "{{x}}". The app puts a blank between the brackets (`withoutMarks` in `start.ts`). Whoever adds another text from elsewhere to the start sends it through there, too. Otherwise, a single name can make him refuse the whole package.

### A task that he passes on

He sends this to `https://api.openai.com/v1/responses`, with `content-type: application/json` and `authorization: Bearer`, followed by his key. OpenAI gets the last text of the answer.

```
{"model":"…","instructions":"…","reasoning":{"effort":"…"},
 "tools":[{"type":"mcp","server_label":"…","server_url":"…","require_approval":"never","authorization":"…"}],
 "store":false,"input":"…"}
```

`model`, `effort`, `instructions` and `server` stand in the recipe, each as a text that he has to make safe for JSON. `server_label` is the recipe's name, with `_` instead of `-`. `authorization` is the sign-in with the recipe's name, and it's only in there if `hasSignIn` is `true`. `input` is the values of the tool, as one JSON string.

**Every tool goes out with `strict: false`.** Otherwise OpenAI makes every field required, and the AI invents values for those that nobody mentioned. In the first real conversation it replaced a note that didn't exist, and a wish got lost.

### Home Assistant

Hardly any Home Assistant has a certificate. So he takes its [encrypted way for phone apps](https://contributors.home-assistant.io/companion/mobile-app-api/encryption/). Both have a secret for that, his `sign-in home-assistant`. After people have connected him, it never goes through the air again. `ask-home.ts` is his half.

**What he does when OpenAI calls one of the `tools`,** always one job after the other:

1. **If it has a `script`, he asks what `number` says.** The answer is `m` from now on, exactly as it came. It's Home Assistant's time in microseconds, so he needs no clock. If that clock was ahead once, it's the next number after the last one.
2. **He sends the job to the script,** as `call_service`: `{"domain":"script","service":"boopler_k3f9","service_data":{"m":1798514522594123,"call":{…}}}`. `call` is what came from OpenAI, unchanged. **Whatever comes back means nothing.** `{}` also comes when Home Assistant couldn't read the message, and the status is 400 when an action has failed. While a slow device is still working, nothing comes at all.
3. **He asks what `asks` says, every time,** and OpenAI gets the answer. Home Assistant knows by itself whether it worked, whether it failed, or whether the device isn't done yet. Without a `script`, this is the only step.

**He waits at most 10 seconds for each answer.** If step 2 takes longer, he needs a new connection for step 3, because the old one still waits. If nothing comes that he can believe, OpenAI hears one of these two:

- After step 2: "Home Assistant doesn't answer any more, so nobody knows whether it worked."
- Before it, or without a `script`: "Home Assistant can't be reached. Nothing has changed."

**How he asks:** as `render_template`, with `{"a":{"template":"{{ n + 1 }}|…","variables":{"n":123,"m":1798514522594123,"call":{…}}}}`. After the `|` comes the question. He can copy it from the recipe as it stands there, because both are JSON. `m` and `call` are only in there when he has them.

- `n` is a new random number each time, from 0 to 1,073,741,823.
- **He only believes an answer if `a` is a text that begins with the next number and `|`,** here `124|`. The rest is what he wanted to know. An old answer can't begin like that, and neither can his own question, which somebody could send back to him. Both would open, because the two directions have the same key.
- Everything else counts as no answer. He never tries it without encryption.
- **No answer is longer than 3,072 bytes,** because the question cuts it off at 1,900 bytes of text. That goes by bytes and not by letters, and no letter gets cut into pieces. He refuses anything longer.

**How he encrypts:** with XSalsa20 and Poly1305, put together like NaCl's `secretbox`. In libsodium, that's `crypto_secretbox_easy`.

- The key is the secret: 64 characters, so 32 bytes.
- The text is the JSON from above, filled up with blanks to a multiple of 256 bytes. Otherwise its length could say what's in it.
- Every message gets a new random nonce of 24 bytes. The same one twice would give away what's in both.
- Nonce, proof and encrypted text go out in this order, as Base64: `{"type":"call_service","encrypted":true,"encrypted_data":"…"}`. It's a `POST` to the `address`, with `content-type: application/json`. Answers have the same form.

**Step by step,** for whoever does it without libsodium:

1. HSalsa20 makes a key of its own for this message, from the secret and the first 16 bytes of the nonce.
2. Salsa20 with 20 rounds makes a stream of bytes from that key and the last 8 bytes of the nonce. Its counter begins at 0.
3. The first 32 bytes of the stream are the key for the proof. The bytes after them get XORed with the text. So the first block of 64 has both.
4. The proof is Poly1305 over the encrypted text, with the key from step 3. It has 16 bytes. Nothing else goes in, neither the nonce nor a length.

For an answer, he takes the nonce in front of it, makes the same stream, and calculates the proof first. He compares all 16 bytes, also after a wrong one, and only decrypts if they're the same.

mbedTLS has `mbedtls_poly1305_mac()` for step 4, once `CONFIG_MBEDTLS_POLY1305_C` is on. It has no Salsa20, and its ChaCha20-Poly1305 is something else. We've tried both ways on the emulated chip with a real Home Assistant. The one without libsodium saves 3 KB of flash, and no memory.

**To check it,** [`home-assistant-example.json`](home-assistant-example.json) has a message and an answer that libsodium itself has made. With `secret` and `nonce`, `text` becomes `body`. `steps` has what comes out in between: the key from step 1, the one for the proof, and the proof. In `answer` stands `said`. `libsodium` has nine more of different lengths.

**What it takes on the chip,** measured on the emulated one, with a cable in place of the Wi-Fi: 10 KB of flash with `espressif/libsodium` 1.0.22~1, and less than 1 ms for encrypting a message. A whole job with its three requests takes at most 10 KB of heap and 3 KB of stack. With a hundred lamps at once, it's 12 KB of heap. For that, he does three things:

- **He puts the text together right where it gets encrypted,** without another copy of it. What stands in the package can come straight from the flash.
- **He sends the Base64 in pieces,** such as 384 bytes at a time. He knows its whole length before.
- **He only makes room for the answer once the request is out** and its room is free again.

Without these three, it was 23 KB for one lamp and 30 KB for a hundred. The recipe itself has 4.1 KB for lamps and 4.9 KB for a home with everything, however many devices there are. `check.ts` keeps it below 5. A connection with `https` takes 18 KB and 0.65 s with one small certificate, and 22 to 26 KB with a usual chain of three (measured on the firmware side).

**What the app does** (`connect-home.ts`), with the sign-in of an administrator:

- `devicesAt` lists what's at home, with its room. For a group or a scene, it also has the hidden parts, and the app has to show them. What Home Assistant shows to its own assistant is picked already, except for [plugs that could be the freezer](#turn-everything-off). As in the shared device rules ([`plans.ts`](../connections/devices/plans.ts)), he only looks at locks and water heaters, and for now also at garage doors, gates and windows. Fans and humidifiers he may change here, because Home Assistant's own tools could do that before, too.
- `connectHome` puts four things into Home Assistant: his registration, a list of what people have picked, a script and a counter. If he's connected already, they replace the old ones.
- `allowDevices` changes the list, when people pick others later. It also says which groups still work: all that's in one has to be picked. The app should show that. If something new is hidden in a group since the last time, it has to show that before. He then needs a new package, too.
- `disconnectHome` takes all four away again.
- Afterwards the app gives the sign-in back (`POST /auth/revoke`), so nothing of it stays anywhere.

**The rules are in Home Assistant, not in him and not in the words for the AI.** So they hold for everything that he sends:

- **What isn't in the list doesn't exist for him.** He can't change it, and he can't ask about it either.
- **The script takes every message only once, and only for ten seconds.** That's why nobody can send an old one again. Each `m` has to be higher than the last one, so it doesn't help to turn Home Assistant's clock back either.
- **It only knows the actions in `home-assistant.ts`,** each for its own kind of device.
- **For a scene or a group, all of this also holds for everything that's in it,** on every level, and at the moment when he uses it. So nothing happens if there's a lock in there, a garage door, or a lamp that people haven't picked. It also counts when somebody has added it later.
- **Hidden parts belong to where people have seen them.** When somebody makes one lamp of three bulbs, Home Assistant hides the bulbs, so nobody can pick them by themselves. The app shows them with the lamp (`parts`). Whoever picks the lamp says yes to these three as well, but only in this lamp. In the list, they stand as `light.bulb_1 in light.lamp`.
- **Only what's hidden becomes a part, and nothing that's out for another reason.** With something like that in it, he can't use the whole scene or group. That goes for what's only there to set a device up, such as the privacy mode of a camera, and for the switches in the next point.
- **He doesn't get a switch that opens a door,** as far as anybody can know it. When people show a switch as a lock in Home Assistant, it counts as one. UniFi Access and the alarm systems of Bosch and Yale have doors or locks as plain switches, so those are out, too. No others do, of the 1,097 switches that Home Assistant 2026.12.4 names itself. **But nobody can know what hangs on a relay or a plug,** such as a garage door or an iron, and a sauna stands there as heating. So the app has to say it where people pick (below).
- **Scenes from elsewhere are out,** such as from another maker's app. Home Assistant doesn't know what's in them.
- **Groups from elsewhere count the same if they say what's in them.** Rooms from the Hue app do, and since Home Assistant 2026.4 also groups from Zigbee2MQTT and ZHA. All others count as one lamp, so a lamp that people haven't picked can still go on with one of those.

They are needed. When people wanted the garage door open or the front door unlocked, the AI tried it in 10 of 12 tries, although its words say that he never changes them. The script refused every time, and then he said that he can't.

#### "Turn everything off"

**It doesn't mean the freezer.** Before, his AI also switched off the freezer, the router, a plug called "Keller", and the heating, in 24 of 25 tries. These rules are in Home Assistant, too:

- **What could be the freezer or the router never goes off,** not even by name. He can say whether it's on, and switch it on. That also counts for a plug whose name says nothing, such as "Keller" or "Smart Plug 2", and for a group with one of them. The words for that are in [`plugs.ts`](../connections/devices/plugs.ts), the same as without Home Assistant.
- **He says why, and what helps:** people can do it by hand or in Home Assistant. For "Keller", a name there that says what's on it solves it, such as "Kellerlampe". Then the app has to read the devices again and call `allowDevices`.
- **The app doesn't pick them from the beginning** (`couldRun`), and no scene with one of them either. A scene does what people have put into it, also with the freezer.
- **The heating stays on, unless people ask for it.** With every call, his AI has to say how somebody asked (`asked_for`): by name, all of a kind, a room, or everything. Only the first two switch it off. His AI can be wrong about that, but then nothing breaks, and he can switch it on again.
- **Blinds, locks and sensors stay out of "everything", and he says so.** Home Assistant can't switch them like that, and wouldn't say anything.

**The first rule is only for now.** It's stricter than with a computer. There, the program sees what people have really said. Here, only his AI knows, and nobody can check it. We tried a list of words, a question afterwards, and a field for the answer. Each of them was wrong now and then, and "Schalt die Gefriertruhe nicht aus" switched it off in 5 of 5 tries. With the router off, he couldn't even switch it on again. So this rule goes away once people can give a yes that no AI can give itself, such as a press on him.

**In a real Home Assistant, none of 107 tricks switched one of these off,** such as another way to write the ID or the answer. After "everything off", the heating stayed on in 105 of 105 tries, and people who asked for it got it in 20 of 20. After "Don't turn off the heating", it was off for a moment in 1 of 25, and his AI switched it on again by itself. Four things made the difference:

- **"Never for what should stay as it is"** in the description of the tool. Without it, "Don't turn off the heating" switched it off in 4 of 7 tries. Two examples in that sentence made it worse.
- **"Another word for the same thing is by name, too".** Without that sentence, "the plug in the cellar" didn't find the one called "Keller" in 10 of 12 tries.
- **Each kind needs its own reason, and only in the answer.** With one sentence for all of them together, it was wrong in 15 of 86. With the reasons in the list of the devices, "Mach das Licht aus" switched off all lights at home in 8 of 10.
- **The rest has to happen all the same.** When a lock in the call made him refuse everything, his AI tried again in small pieces, and the freezer went off.

**The words for the AI are measured,** with 71 wishes in German and English. With the final words, 216 of 222 tries were right. In three of the others, he took the plug "Keller" for "das Licht im Keller" and switched it on. Four things made the difference:

- **`named`:** it first writes down what people have called it. Before that, it turned on the floor lamp ("Stehlampe") in 28 of 40 tries when somebody wanted a lava lamp ("Lavalampe") that isn't there.
- **Both halves of the sentence about other words:** another word for the same thing is fine, something similar isn't. With only the second half, "Tischlampe" didn't find the "Schreibtischlampe" in 14 of 20 tries.
- **The answer names what was switched.** So he says "Die Stehlampe ist an", even when it's the wrong one.
- **It says when nobody knows yet.** With a slow device, he passed that on in 18 of 18 tries, such as "Ich weiss noch nicht, ob …".

**People have to read this before they say yes:**

> **English:** The Boopler puts four things into your Home Assistant: a device, a list of what you've picked, a script and a counter. They make sure that he only knows and switches what's in the list, and that nobody can send an old command of his again. When you disconnect him, all four are gone.
>
> **German:** Der Boopler legt vier Dinge in deinem Home Assistant an: ein Gerät, eine Liste mit allem, was du ausgewählt hast, ein Skript und einen Zähler. Sie sorgen dafür, dass er nur kennt und schaltet, was in der Liste steht, und dass niemand einen alten Befehl von ihm noch einmal schicken kann. Wenn du ihn trennst, sind alle vier wieder weg.

**And this where they pick:**

> **English:** Leave out what opens a door or gets hot, such as a door opener, an iron or a sauna. The Boopler listens to everybody who's near.
>
> **German:** Lass weg, was eine Tür öffnet oder heiss wird, zum Beispiel einen Türöffner, ein Bügeleisen oder eine Sauna. Der Boopler hört auf alle, die in der Nähe sind.

**And this above the plugs that aren't picked** (`couldRun`):

> **English:** We haven't picked these yet, because the freezer, the router or the heating could hang on them. The Boopler can switch them on, but never off. If something else hangs on one, give it a name in Home Assistant that says so, such as "Cellar lamp". A scene does what you've put into it.
>
> **German:** Diese hier sind noch nicht ausgewählt, weil die Gefriertruhe, der Router oder die Heizung daran hängen könnte. Der Boopler kann sie einschalten, aber nie ausschalten. Hängt etwas anderes daran, gib der Steckdose in Home Assistant einen Namen, der das sagt, zum Beispiel "Kellerlampe". Eine Szene macht, was du darin eingestellt hast.

## How he gets it

The app asks and he answers, once the two have agreed on an encryption and he has heard the app's sound (`boop/pair.ts`). Our software can give him the same things, to let him work without the computer.

| The app asks         | What it means                                                                                                             | He answers                                                                                                                                                               |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `tell`               | Who are you, how is your Wi-Fi, and what do you have?                                                                     | `here`, with the beginning of the SHA-256 of each part, plus optional `battery` (0–100) and `isCharging` once proved. If he belongs to somebody, `asks` is in there, too |
| `prove`              | You're ours, see [rule 1](#what-keeps-his-secrets-with-his-people)                                                        | `ok`, or `no` with `not-yours`                                                                                                                                           |
| `look`               | Which networks do you see?                                                                                                | `networks`, the strongest first                                                                                                                                          |
| `join`               | Try this Wi-Fi                                                                                                            | `ok`. How it went is in the next `here`                                                                                                                                  |
| `take`, then content | Here comes your key, your package, a sign-in, or your `home` or `program` with our software: this long, with this SHA-256 | `ok`, or `no` with `too-long`, `broken` or `not-understood`                                                                                                              |
| `settings`           | Your name, your color, when you go off                                                                                    | `ok`                                                                                                                                                                     |
| `keep`               | That was all                                                                                                              | `ok`, or `no` with `incomplete`, `no-wifi`, `no-internet` or `not-kept`                                                                                                  |
| `leave`              | I've heard it                                                                                                             | `ok`, and he switches Bluetooth off                                                                                                                                      |

- **Over Bluetooth, he has one service with two endpoints,** as Espressif's `protocomm` makes them. Every question is a write, and his answer is what the app reads from the same endpoint afterwards. He has to say the address of the service all the time while he's awake, because the iPhone's sheet finds him by that. `protocomm_ble_start()` does it by itself. The addresses are in [`air.ts`](../../boopler/phone/air.ts):

  | What                                          | Address                                | In `protocomm_ble_config_t`              |
  | --------------------------------------------- | -------------------------------------- | ---------------------------------------- |
  | The service                                   | `27260000-3a3a-4710-bcca-0040e30d75e6` | `service_uuid`, with the last byte first |
  | `session`, for the agreement on an encryption | `27260001-3a3a-4710-bcca-0040e30d75e6` | `{ .name = "session", .uuid = 0x0001 }`  |
  | `home`, for everything in the table above     | `27260002-3a3a-4710-bcca-0040e30d75e6` | `{ .name = "home", .uuid = 0x0002 }`     |

- **He works alone, or he belongs to our software.** As soon as he keeps the one, he forgets the other. His notes stay until both can hand them over.
  - **Alone,** he has a `key`, a `package` and a `sign-in` for each service that needs one.
  - **With our software,** he has a `home` and a `program`. `home` is his secret with it. `program` is nothing secret and can change by itself. Most of them get both over the Wi-Fi and not this way. It's the same to him.
- **The old ones stay until `keep`.** If the connection breaks before that, nothing has changed for him.
- **He only gets what's new.** He names what he has by its fingerprint, and never gives any of it back. For a sign-in that he has renewed himself, he keeps the name of the one from the app, so an older one never replaces it.
- **In pieces of at most 496 bytes,** in both directions. The first byte says whether more follow (1) or it's the last one (0). He gives one back for every piece. If his own answer is longer, the app asks for the rest with a piece that has only this byte. A message without any byte is something else: with it, the app asks whether he has heard the sound.
- **A new one with a package of 22 KB takes 61 pieces** there and back.

**What each part is, and how long it can be:**

| Part                | What it is                                                                                                                                                                                                                           | At most     |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------- |
| `key`               | The key from OpenAI, and nothing else                                                                                                                                                                                                | 512 bytes   |
| `package`           | [The package](#the-form)                                                                                                                                                                                                             | 32 KB       |
| `sign-in <service>` | What he needs for this one service, and nothing else. For Home Assistant, it's the `secret` with its 64 characters                                                                                                                   | 3,072 bytes |
| `home`              | His secret with our software, the one from `add.key`. Exactly 64 characters, `0` to `9` and `a` to `f`, with no name and nothing else around it                                                                                      | 64 bytes    |
| `program`           | JSON with exactly two fields. `certificate`: whose signature he trusts, as PEM with at most 2,048 characters (`ca` in `add.key`). `address`: where our software was last, such as `192.168.178.20:9443`, with at most 128 characters | 2,560 bytes |

If a part is longer, he says `too-long` before it comes. If a `package`, a `home` or a `program` has another form, he says `not-understood`.

**An app can be newer than his program,** such as when he was in his box for months. So if he says `not-understood` to a package, the app gives him the same one once more, only with the marks that every program knows (`older` in `give.ts`). Then he works, and only can't do what the newer mark is for, such as saying how full his battery is. That's why he has to refuse a mark that he doesn't know. Otherwise, his AI hears the bare mark.

## What keeps his secrets with his people

Somebody who visits, finds him or buys him can set him up, too. He then still has the key, the sign-ins and the notes of the people he belongs to. The firmware team noticed that a strange package could have sent them anywhere. **With these five rules, a stranger gets none of it.** His firmware needs all of them. What somebody can still do who knows the Wi-Fi's password is [below](#whats-left-a-home-without-encryption).

**1. Whoever set him up can change him, and nobody else.**

- As soon as he has a `key` or a `home`, he belongs to somebody. From then on he only answers `tell`, `prove` and `leave`, and everything else with `no` and `not-yours`, until the app has shown in this connection that it's them.
- Until then, `here` only names his `key` or his `home`, and `asks` is in there: 32 characters, `0` to `9` and `a` to `f`.
- The app answers with `{"do":"prove","proof":"…"}`. **The proof is an HMAC with SHA-256,** 64 characters long:
  - its key is the SHA-256 of that key or home, as text with 64 characters. For a `home`, that's what our software keeps as `credentialSha256`,
  - its text is `boopler owner `, followed by `asks`.
  - `mbedtls_md_hmac()` calculates it. The chip's own unit for that can't, because it only takes keys that are burned into it.
- **An example:** his key is `made-up-key`, and `asks` is `000102030405060708090a0b0c0d0e0f`. Then its SHA-256 is `1f0991ebdd753c9eafe74bc140e4e9f0be27ef196f1b36f4aec4e15944c1dcbf`, and the proof is `5d665d36055d6f55376f66f69783990b863bc0609823467464ee531d3d6bd97b`.
- **Each number counts for one try.** After that, right or wrong, he makes a new one. It has to be really random. While his radio is off, such as on the cable, the chip needs `bootloader_random_enable()` for that.
- **This counts for every way in:** also for the setup page in a Wi-Fi of his own, and for every command over USB.
- **How long it counts:** until the connection ends. On a cable, that's when it's pulled out or when setup is over, whichever comes first.
- **Whoever can't show it has to empty him with his button.** Then he forgets everything from his people, also the notes and the Wi-Fi, and he's new.

**2. His OpenAI key goes to OpenAI and nowhere else.** A package has no mark for it. It's only in the two requests that he writes himself: the conversation, and a task that he passes on. Both addresses are in his program.

**3. A sign-in only goes to the place that it came with.**

- A recipe gets the sign-in with its own name and no other: with `request` in a header, with `pass-on` at the `server`. With `home-assistant`, it never leaves him, so a new address needs no new one.
- Its place is the whole `address` as it stands in the recipe, together with the certificate for it, or the `server`. Another `kind` is another place, too.
- **If a new package changes the place, the sign-in doesn't count any more.** He leaves it out in `here`, and `keep` answers `incomplete` until it comes along again. All other changes, such as a new text for the AI, need no new sign-in.
- He compares with the package that he has. **When he keeps a new one, he forgets every sign-in that it doesn't need.** So it doesn't work in two steps either, first with a package without the service and then with one that has another place for it.

**4. Nothing leads a request somewhere else.**

- **He follows no redirect,** for no request. `esp_http_client_perform()` does it up to ten times by itself and takes every header along, so it needs `disable_auto_redirect`.
- After `https://` come a host, maybe a port, and the path. The host has only letters, digits, `.`, `-` and `_`, or it's an IPv6 address in square brackets. Nothing is filled in before the path.
- **No part of the finished path may be `.` or `..`.** Otherwise `{{argument light}}` could go up in the path, on the same host. He looks at the finished address and not at each value, because `.` and `.` next to each other also make `..`. `%2e` counts as a dot, and `\` as a `/`. If it happens, he sends nothing. If a recipe already has it, he refuses the package.
- **Everything goes out with `https`.** Only the `address` for `home-assistant` may begin with `http://`, because what he says there is encrypted already.
- **A `script` begins with `boopler_`,** and after that come only small letters, digits and `_`. People may have other scripts at home, such as one that opens the door. `script` and `number` only come together.
- He writes `host`, `content-length`, `transfer-encoding` and `connection` himself.
- A header or an address that isn't one line of plain letters (ASCII) never goes out, also not after he has filled it in.
- **For OpenAI he only trusts the certificates in his program.** One from the package only counts for a `request` to somebody else or for `home-assistant`, both with `https`, and for no other recipe.

**5. He refuses a package that breaks one of these rules.** Also one with a part, a kind, a field or a mark that he doesn't know, or with a part in it twice. The marks in the start count, too. He looks when he gets it and says `not-understood`, and the old one stays. The code that looks has to be the one that also reads the recipe for the request. Otherwise the two can understand it differently, such as when a field is in there twice.

**What the app has to do for it:**

- **Before it gives him a new key or home, it saves the SHA-256 of that one, too.** It forgets the one before only after his `ok` to `keep`. So it always gets in again, wherever the connection breaks. An old key itself can go at once.
- **That SHA-256 is worth as much as the key to somebody who has him in their hand.** So it belongs into the phone's keychain, or into a file that only its owner can read, such as `devices.json`. It belongs into no log.
- **If he isn't theirs, it says so,** and what will be gone, before it asks anybody to empty him.
- After a new package it asks `tell` again, and gives him every sign-in that he doesn't name. If it has none that still works, people sign in there again, or it leaves the service out.

**Only rule 1 keeps what he hears.** A package also tells the AI what to do. So whoever may give him one can have everything sent to themselves that is said near him, and what his notes and his services say. No rule about addresses helps against that.

### What's left: a home without encryption

Only 2.7 % of the Home Assistants that [report it](https://analytics.home-assistant.io/current_data.json) have a certificate of their own (20,791 of 782,018, on 29 December 2026). He talks to all of them in the [encrypted way](#home-assistant). **So somebody who knows the Wi-Fi's password can't read what he says, can't switch anything, and can't send an old message again.** This is what they can still do:

- **See when he talks to Home Assistant,** and whether he switches something or only asks.
- **Block it.** Then he says that it didn't work.
- **Send a message again right after a power cut,** if Home Assistant starts with the wrong time then. That happens on a computer without a clock of its own, such as many a Raspberry Pi, and Home Assistant only writes down every 15 minutes what the script has taken. Even then, it only switches something from the list.
- **Listen while people connect him.** Without a certificate, the password that they type in for Home Assistant goes through the air readable, and his secret right after it. It's the same whenever they sign in there in a browser. We can't close this moment: Home Assistant makes the secret itself, and only says it in this one answer. **If people can also reach theirs with `https`,** for example over its own cloud, the app should connect over that address. Then nobody in the Wi-Fi hears anything. He still gets the address at home.

**The app gives him the `http://` address whenever Home Assistant answers there.** What he says is encrypted anyway, and `https` takes twice as much of his memory during a conversation. So we don't promise anything for homes that only have `https`, until somebody has measured it on a real board.

Whoever can read his flash has the secret, too. With it, they can do everything in Home Assistant that the person may do who connected him. Against that, only an encrypted flash helps, and taking him out of Home Assistant.

**The old way is gone.** He used to call the tools of Home Assistant's AI access, and sent its key along readable every time. We wouldn't have sold him with Home Assistant like that. The old way would also have stopped working by itself: in 2026.12.4, those tools have other names than before, and he keeps the names in his package.

### How sure this is

All of it is tried, with made-up secrets: `handover-check.ts` here, plus standalone checks with manipulated packages, a redirect, another Wi-Fi, and a real Home Assistant in a container (2026.12.4 and 2024.8.3). [2024.8](https://www.home-assistant.io/blog/2024/08/07/release-20248/) is the first one that knows everything in the script, and 98.3 % of those that report run it or a newer one. The emulated chip has switched a lamp in it, and so has GPT-Live, in three conversations in German and English. No real Boopler and no real lamp has done any of it yet.

## What's not in here yet

- **What was said last time.** So far he only keeps notes. The software sends the last conversation along.
- **More for timers,** such as stopping one or asking how long it still takes.
- **Renewing sign-ins** that run out. The address where he does that belongs to the place of the sign-in, too.
- **Handing over his notes** when he moves from one to the other, and removing him in the app. Both only for somebody who has shown that he's theirs.
- **Google's calendar and mail.** A recipe can already send the headers that Google wants besides the usual ones: `Mcp-Method: tools/call`, `Mcp-Name: {{name}}` and `MCP-Protocol-Version`. **The person's yes needs a new kind of recipe:** Google answers with a `requestState`, and he sends the same request again with it and the yes. The second call also needs a field for a no. Without one, OpenAI's small text model still deleted an appointment after a clear no in 6 of 24 tries. With one, nothing was deleted in 298 tries without a clear yes. Here the same kind of model calls the tools, so that has to be tried again with him.
- **The app's page for Home Assistant.** So far there's only what it does behind it, without the sign-in. The page should also say which scenes he can't use, and why.
- **Reading a shopping list.** He can put things on one in Home Assistant and cross them off. But this way, it doesn't tell him what's on it.
- **Updates.** What he asks for and when he takes it is in [`shared/updates`](../updates/README.md). It needs no new field, neither in `program` nor in the package. Our software can offer him a new program already. Alone, the address is fixed in his program: `updates.boopler.ai`.
  - **He looks by himself,** also if nobody opens the app. We promise security updates on the landing page. And for whatever is sold from 11 December 2027 on, [EU law](https://eur-lex.europa.eu/eli/reg/2024/2847/oj) wants them to come automatically where that's possible, unless somebody switches it off (Annex I).
- **Other AIs than OpenAI.**

**Tried in four real conversations on 28 December 2026,** with made-up voices and a stand-in. He turned on the lamp, noted a wish and knew it in the next conversation, said right away that he can't order a pizza, and went off after a goodbye. Each of that was tried once or twice.
