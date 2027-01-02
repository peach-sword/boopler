# Boopler conversation protocol v3

One tap opens a spoken conversation. The microphone stays open while people talk, pause, interrupt
and wait for a tool. A second tap, a spoken goodbye or 30 quiet seconds after Boopler's last answer
close it.

- **State:** implemented across the shared gateway (`../shared/v3-*.ts`), the Official companion
  (`../companion/official/`), and the unified desktop program (`../boopler/`). Conversations are
  saved in `../shared/memory/`, and the next one starts with them, as section 10 says. Official no
  longer serves v2: an older app is told to update.
- **Who decides:** the AI. It alone decides whom words were for, when it answers, when it stops and which
  tool it uses. The host doesn't check any of that, the same as Codex's own app.
  [Section 5](#pauses-early-answers-and-people-nearby) says what that showed.
- **Who uses it:** one contract for the phone app, the future puck and desktop companions.
  `../shared/memory/` is the memory store.
- **Voice model:** decided. Both routes use GPT-Live 1.2.
  [Section 12](#12-what-a-provider-adapter-must-show) has the measurements behind it. Every build
  still goes through its own review and required checks.
- **Words used here:** the _client_ is the phone app or the puck. The _companion_ is the desktop
  side. The _provider_ is the voice model behind it. The _host_ is the companion's own code that
  owns tools, permissions and timers.

Values marked **start** are starting values that a build may correct with a measurement, in a
reviewed change to this file. Everything else is a rule.

## 1. The rules that never change

1. **Green means Boopler hears you.** The light is peach from the tap, and turns green only when the
   open conversation has accepted the microphone's sound. It stays green while Boopler speaks, during
   pauses and during a goodbye. Only while Boopler is thinking, it's peach again, and Boopler still hears
   everybody. The microphone never captures without a light. Off means that capture has stopped.
   Section 4 has every light.
2. **A tap toggles.** One tap opens, the next one closes at once, also in the middle of speech or
   work. Nobody taps to end a question, interrupt or answer Boopler. Two presses, three and a long one
   are something else only while it's off, and only if somebody has put something on them
   ([section 17](#17-two-presses-three-and-a-long-one)).
3. **There are no turns.** The client never says that a question is over. No silence rule, loudness
   rule or length limit on the client or the gateway ends one.
4. **Sound flows both ways at once** for the whole open time.
5. **Only a tap opens the microphone.** A reconnect, a wake-up, a restart, an error or a message
   from the companion never does.
6. **The companion owns the inactivity timer.** Boopler's answers and its work keep the microphone open.
   Talk that it doesn't answer keeps it open for 30 seconds longer at most.
7. **One conversation per paired device.** Each opening has a new generation number and a new
   provider session. Anything late from an old one is dropped.
8. **Nothing is replayed.** No sound and no tool request is sent again after a close, a loss or a
   restart.

## 2. Transport, pairing and versions

Transport security and pairing are v2's, unchanged:

- `WSS`, also on loopback. The client checks the companion's CA, certificate dates and address, and
  refuses redirects. The companion binds only to loopback or to its own private address.
- `Authorization: Bearer <paired-device-credential>`, matched against the pairing list before the
  upgrade. Every device has its own credential, engine, conversation and memory. HTTP 401 means a
  missing, wrong or revoked credential, 503 means capacity or shutdown (retry after at least one
  second). Query parameters are refused.
- The pairing list is read again before each upgrade and once per second. Removing or rotating a
  credential, or an unreadable list, closes the affected sockets with `pairing-revoked`.
- At most 16 devices at once. No WebSocket compression. No credential, transcript or sound in
  default logs.

**The new path is `GET /v3/session`.** After the upgrade the client sends, within five seconds:

```json
{ "type": "session.hello", "protocolVersion": 3 }
```

The companion answers:

```json
{
  "type": "session.ready",
  "protocolVersion": 3,
  "connectionId": "<uuid>",
  "revision": "0e77aba5be5c",
  "inactivity": { "defaultSeconds": 30, "minSeconds": 10, "maxSeconds": 120 }
}
```

`revision` is optional and names the build for the log. A client that wants display text adds
`"captions": true` to its hello. The puck leaves it out.

How a Boopler gets its credential with one press, and how it finds the companion again, is in
[section 15](#15-adding-a-boopler). What it's told about itself is in
[section 16](#16-what-its-told-and-what-it-tells).

There is no conversation reference in the hello, unlike v2. The desktop finds the memory by the
verified pairing, so the puck stores nothing about a conversation.

### Old and new versions never mix

| Client | Companion            | What happens                                                                                                                                                                               |
| ------ | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| v3     | v3                   | As described here                                                                                                                                                                          |
| v3     | v2 only              | `/v3/session` doesn't exist there. Once TLS is verified, any HTTP refusal other than 401 or 503 means "Update Boopler on your computer". The client doesn't try `/v2/session`              |
| v2     | v3, still serving v2 | The old app keeps its old behaviour on `/v2/session` during the migration                                                                                                                  |
| v2     | v3, v2 retired       | The companion accepts the authenticated upgrade, answers the v2 hello with `{"type":"error","code":"update-required"}` and closes with 1008 `update-required`. It starts no engine         |
| other  | v3, on the new path  | A `protocolVersion` other than 3 gets `{"type":"error","code":"version-unsupported","supportedVersions":[3]}` and close 1008 `version-unsupported`. The client shows that an update is due |

Shipped v2 apps can read `update-required` but have no text for it, so they show a failed
connection.

A client never offers the question mode as a fallback, and a companion never answers a v3 hello with
v2 messages. v2's `turn.*`, `cue`, `audio.start`, `audio.end`, `confirmation.*` and
`resumeConversationId` don't exist in v3 and are `bad-message`.

## 3. Wire format

Each WebSocket message is one UTF-8 JSON object of at most 2,048 bytes, or one binary sound frame.
Sound is mono, 16,000 samples per second, signed 16-bit little-endian PCM in both directions. The
client mixes its microphones into one track.

| Offset | Size         | Field                                                                       |
| ------ | ------------ | --------------------------------------------------------------------------- |
| 0      | 1            | Channel. `0x01` from the microphone, `0x02` to the speaker                  |
| 1      | 4            | Generation, unsigned 32-bit, big-endian. It takes the place of v2's turn ID |
| 5      | 4            | Sequence, unsigned 32-bit, big-endian                                       |
| 9      | 640 or 1,280 | PCM, 20 or 40 ms                                                            |

**IDs.**

| ID               | Made by   | Rule                                                                                                                  |
| ---------------- | --------- | --------------------------------------------------------------------------------------------------------------------- |
| `connectionId`   | companion | New for every socket. For logs                                                                                        |
| `generation`     | client    | 1 for the first conversation on a socket, then exactly one more each time. Names one opening from start to retirement |
| `sequence`       | sender    | Starts at 1 for each generation and direction. One more per frame, without gaps                                       |
| `conversationId` | companion | New UUID for each opening, sent in `conversation.open`. For logs and the desktop's work records. Grants nothing       |
| `warningId`      | companion | Starts at 1 for each generation. One per inactivity warning                                                           |

Reconnect before a counter would wrap. A receiver checks channel, length, generation and sequence
before it uses a frame.

### From the client

| Type                 | Fields                                                          | Meaning                                                                                                                                             |
| -------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `conversation.start` | `generation`, optional `inactivitySeconds`, `press` and `waits` | Somebody tapped. The microphone may already capture, but no frame goes out before `conversation.open` `press` and `waits` are in section 17         |
| `conversation.sure`  | `generation`                                                    | No other press follows. Only after a start with `waits`, see section 17                                                                             |
| `conversation.close` | `generation`, `reason`                                          | The client has already stopped the microphone and the speaker. Reasons: `tap`, `background`, `locked`, `microphone-lost`, `audio-fault`, `settings` |
| `output.ack`         | `generation`, `sequence`                                        | This frame has been played. One per frame, in order                                                                                                 |
| `output.cleared`     | `generation`, `throughSequence`, `playedSequence`               | Answer to `output.clear`. `playedSequence` is the last frame that was really heard, 0 if none                                                       |

The companion refuses any other type, a missing or extra field and a wrong value with `bad-message`.

### From the companion

| Type                    | Fields                                                          | Meaning                                                                                                                                                                                                       |
| ----------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `conversation.open`     | `generation`, `conversationId`, `inactivitySeconds`, `memory`   | The provider session is ready. **Send microphone frames from now on**, the ones that waited first. `memory`: `continued`, `fresh` or `unavailable`                                                            |
| `input.ack`             | `generation`, `sequence`                                        | The companion took this frame into its ordered queue. It doesn't say that the provider heard it                                                                                                               |
| `output.clear`          | `generation`, `throughSequence`                                 | Stop now and throw away every frame up to this one that hasn't been played                                                                                                                                    |
| `inactivity.warning`    | `generation`, `warningId`, `remainingMs`                        | Play the short warning sound. Usually 5,000 ms are left                                                                                                                                                       |
| `inactivity.reset`      | `generation`, `warningId`                                       | That warning no longer applies                                                                                                                                                                                |
| `conversation.thinking` | `generation`, `thinking`                                        | `true`: Boopler is looking something up or doing something, so its light says that. `false`: green again. Only the light changes, and the microphone stays open                                               |
| `conversation.closing`  | `generation`, `reason: "voice"`                                 | The spoken goodbye was accepted. A short farewell may follow. The light stays on until `conversation.ended`                                                                                                   |
| `conversation.ended`    | `generation`, `reason`, optional `error`, optional `lowBattery` | **Close the microphone now.** Exactly one per started generation, unless the socket closes first: then everything ends. `lowBattery: true` when the latest `device.status` had battery ≤ 5 % and not charging |
| `conversation.retired`  | `generation`, `unresolvedWork`, `metrics`                       | The desktop has finished cleaning up. A new start is allowed from here. Exactly one, after `conversation.ended`                                                                                               |
| `caption`               | `generation`, `role`, `text`                                    | Display text as it arrives, only if the hello asked for it. A fragment, never proof of a finished sentence or answer                                                                                          |
| `button.answered`       | `number`, `result`                                              | What came of `button.pressed`, see section 17                                                                                                                                                                 |
| `error`                 | `code`, optional `supportedVersions`                            | The socket is about to close                                                                                                                                                                                  |

A client ignores companion fields and types it doesn't know. Reasons for `conversation.ended`:
`tap`, `client-stopped`, `voice`, `inactivity`, `limit`, `memory-cleared` and `failed`. Only
`failed` carries an `error` code from section 9.

`metrics` holds numbers only: `openMs` (start to open), `durationMs`, `inputFrames`, `outputFrames`,
`playedFrames`, `clearedFrames` and `clears`, the number of `output.clear` in this conversation.
`clearedFrames` holds every frame that was made and not played: cleared on the client, dropped on the
desktop before it was sent, or left when the conversation ended. `unresolvedWork` is true when a change may
have happened but its result isn't known yet.

**No longer sent.** Until 28 December 2026 the companion counted interruptions itself. It announced that with
`countsInterruptions` in `session.ready`, sent `conversation.interrupted`, and added the metrics
`interruptions`, `unverifiedInterruptions` and `stoppedFrames`. A client may still accept them from an older
companion. Without them, each `output.clear` it receives is one interruption.

## 4. One conversation, state by state

| State        | LED and microphone                                                                    | Entered by                                  | What may happen                                                                                                                                                        | Left by                                                       |
| ------------ | ------------------------------------------------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| **Off**      | off                                                                                   | connection ready, or `conversation.retired` | Nothing is captured                                                                                                                                                    | tap: `conversation.start`                                     |
| **Opening**  | **peach**. The microphone may capture already                                         | `conversation.start`                        | The companion checks account and limits, loads the memory and opens one provider session                                                                               | `conversation.open`, tap, failure                             |
| **Open**     | **green** from the first accepted frame, **peach** while it's thinking, microphone on | `conversation.open`                         | Sound both ways. Any number of exchanges, pauses, interruptions, tools and questions. The timer of section 6 runs or is held                                           | tap, spoken close, inactivity, limit, memory cleared, failure |
| **Closing**  | **green**, microphone on                                                              | `conversation.closing`                      | Running work is cancelled first (section 8). Only the farewell plays. Microphone frames are acknowledged and thrown away. No tool starts, and new words change nothing | farewell played, 4 s, tap or failure: `conversation.ended`    |
| **Retiring** | off                                                                                   | client's own stop, or `conversation.ended`  | Section 8 runs on the desktop. Late frames are dropped                                                                                                                 | `conversation.retired`                                        |

**The microphone opens after the tap, and green comes with its first accepted frame.** The start of the
microphone and `conversation.open` can come in either order, so a client keeps them apart:

- A client that can buffer, such as the phone, starts its microphone as soon as it has the permission,
  beside the connection and the start of the provider. It shows peach and "Connecting" from the tap,
  before the permission and the connection, and also while only one of the two is ready.
- The first `input.ack` of this generation turns the light green: the conversation is open, and its sound
  arrived. An open conversation, a started recorder or a captured frame alone doesn't.
- Frames from before `conversation.open` wait in the client's ring (section 5). They go out in order, once,
  and only to the conversation of the same tap. None goes out earlier.
- If the ring is full before that, the tap fails as a whole. Its beginning is never dropped silently.
- Whatever ends the tap, such as a second tap, a refused connection or a locked phone, closes the
  microphone at once and throws the ring away.
- A puck with a ring of one second may start its microphone at `conversation.open` instead. Its green
  still waits for the first accepted frame.

**Nobody has to wait for the green light,** once the microphone is on. Many people start to speak right after
the tap, and the provider takes 1 to 2 seconds to open. As soon as it's open, the companion hands over at once
what waited, not at the speed of speech. On 28 December 2026, 16 silent questions began 0.3 s after the tap.
Boopler understood every word, and answered 2.2 s after the last one. When what waited still went out at the
speed of speech, that took 3.1 s.

**A second start is an error.** `conversation.start` while a generation is opening, open, closing or
retiring is `conversation-order`. A client that is tapped while the old generation retires keeps one
pending start and sends it after `conversation.retired`. Another tap drops the pending start.

### LED and sound on phone and puck

| Situation                                      | LED                          | Sound                              | Phone also shows                                 |
| ---------------------------------------------- | ---------------------------- | ---------------------------------- | ------------------------------------------------ |
| Off, asleep, retiring                          | off                          | –                                  | –                                                |
| Connecting, from the tap                       | peach                        | –                                  | "Connecting"                                     |
| Open and hearing, whether someone talks or not | green                        | Boopler's voice when it speaks     | "Listening". Captions, if wanted                 |
| Boopler speaks, Boopler asks back              | green                        | Voice                              | –                                                |
| Boopler is thinking                            | peach                        | Short spoken progress updates      | "Thinking"                                       |
| Five seconds before the end                    | green                        | One gentle sound, under 0.5 s      | –                                                |
| Goodbye                                        | green                        | Farewell, at most 4 s              | –                                                |
| Closed by tap, goodbye or inactivity           | off                          | –                                  | –                                                |
| Closed with battery ≤ 5 % (not charging)       | 3× brief red blink, then off | –                                  | –                                                |
| Failure                                        | off                          | One short, clearly different sound | What happened and what to do, until the next tap |

- The client turns the light off right after the last captured frame. One piece of code decides about
  light and microphone, so neither can change alone. A crash or reset leaves both off.
- The client plays the two sounds itself from its own storage. They aren't `0x02` frames and need no
  acknowledgment. They never count as activity.
- A puck may use its LEDs for charging, temperature or set-up only while the microphone is closed,
  and in a way nobody can take for these lights. How that looks is the hardware team's choice.

The phone's puck and both desktop apps show the same lights, from
[`puck-light.ts`](../shared/puck-light.ts). The colours, the movement and the times come from the product
page. For the real LEDs they're a proposal to the hardware team: light runs out towards white, so a peach of about
`#ff6a45` is the one to start from. With `#ff9f78`, the peach of the brand, the ring looked pale yellow in the renders.

| Light       | Label      | Colour          | Movement                                                       | When                                                                                                                      |
| ----------- | ---------- | --------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Connecting  | Connecting | peach `#ff7d52` | A comet, once around in 1.15 s                                 | From the tap until the first accepted frame                                                                               |
| Thinking    | Thinking   | peach `#ff7d52` | The same comet                                                 | From `conversation.thinking` with `true` to the one with `false`. An older app's question (v1 or v2) waits for its answer |
| Listening   | Listening  | green `#129c6e` | The whole ring breathes between full and 62 % light in 1.7 s   | The conversation is open and accepts the microphone's sound                                                               |
| Low battery | –          | red `#e0301e`   | 3 brief pulses (180 ms on, 180 ms off; 1.08 s total), then off | Right as an open conversation ends when measured battery is ≤ 5 % and not charging (after capture has stopped)            |
| Off         | –          | unlit           | –                                                              | No conversation: before a tap, after an end, a cancellation or failure                                                    |

Both colours are only the usual ones. In the software, people can pick others for each Boopler (section 16). Red is fixed
for the low-battery warning and is never customizable.

**Low-battery blink at end of conversation (hardware and apps).** Right after an open conversation ends (by tap, goodbye,
inactivity, limit, memory cleared, or failure) and the microphone has already stopped capturing, a Boopler whose measured
battery is **5 % or below** (`0` to `5`) and **not charging** (`isCharging: false`) plays **3 short crisp red pulses**
(`#e0301e`, whole ring: 180 ms on, 180 ms off, repeated 3 times, 1,080 ms total; 25 ms ramps on screens) and then goes
**completely off** — it never stays lit.

- **When it does not play:** while charging (`isCharging: true`), when battery is above 5 %, when the level can't be
  measured (`battery` missing), or when a tap was cancelled before the conversation opened.
- **Interruptible:** a new tap during the red blink cuts it short at once and starts the next conversation in peach.
- **Reduced motion (apps):** under `prefers-reduced-motion: reduce`, show a single calm red fade (900 ms, ending at 0)
  instead of 3 pulses, then completely off.
- **How both sides stay in sync:** the companion includes `"lowBattery": true` on `conversation.ended` when the device's
  latest `device.status` meets the rule. The puck (and phone simulator) also checks its own battery reading locally on every
  conversation end — including tap-to-close and conversations without a computer — so the 3× blink plays once and never twice.

With reduced motion the ring stays still, whole and in its colour. A desktop app follows the companion's
log lines of the same generation: `v3-start`, `v3-listening`, `v3-thinking`, then the end. It can't see the tap itself.

**When it's thinking.** The owner decided on 28 December 2026 that people should see it when Boopler looks something
up, as on the landing page. Only the companion knows when that is, so it decides, and the client only shows it:

- It begins when the voice hands something over, such as a search or a look into the calendar. It ends when Boopler
  begins to speak after that work is done, or 4 s (**start**) after the work if no answer comes.
- What Boopler says while it's still at work changes nothing. In five real questions it said something like "one
  moment" 0.7 to 1.5 s after it had begun, and the answer came 1.4 to 1.5 s after the work was done. With green for
  each word, the light would have changed four times per question.
- **Whoever talks to it meanwhile gets the green light with the first written word,** because it hears them, and an answer to
  them is green, too. If the work still goes on 1.2 s (**start**) after that, it's thinking again. A new piece of work shows
  at once.
- The end of the conversation ends it, too. The companion takes it back before `conversation.closing`, and sends
  nothing more about it after `conversation.ended`.
- It never opens the microphone and never closes it, and it doesn't count for the timer of section 6. A client that isn't green
  yet stays as it is until its first `input.ack`.
- An older client ignores the message and stays green. With an older companion it never comes. The official software
  and the desktop apps show it, too.

### Tap and debounce

| Client                  | A tap is                                                                                                                                                              |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Puck                    | The contact is closed for 20 ms (**start**). The toggle happens then, not on release. The next one needs a release of 20 ms and at least 150 ms since the last toggle |
| Phone                   | The finger lifts within 10 points of where it landed, however long it was down. A scroll isn't a tap                                                                  |
| Screen reader, keyboard | One activation, at least 150 ms after the last                                                                                                                        |

A long press is one tap, unless somebody has put something on it ([section 17](#17-two-presses-three-and-a-long-one)). It
never closes on release what it opened.

## 5. Sound in both directions

### Microphone to companion

- Send every captured frame in order from the first to the last, also silence and also while Boopler
  speaks. The client never gates sound by loudness.
- At most eight frames wait for `input.ack`. Further frames wait in the client's ring: on the
  puck, 1.6 s (51,200 bytes), and up to 2.3 s before the conversation is open. On the phone, ten seconds (320,000 bytes). When the ring is
  full, the client closes the conversation as a lost connection. It never drops or repeats samples
  in the middle.
- The companion's queue to the provider holds at most 15 seconds (480,000 bytes, **start**). Beyond
  that the conversation fails with `input-backlog`.
- The companion hands over every frame at once, also the ones that a Wi-Fi gap held back. It leaves nothing
  out, because pauses are part of what somebody says. On a WebRTC call, 60 ms (**start**) stay back as a
  reserve for short delays of the Wi-Fi. A longer one can put a hole into a word. With the phone's real
  delays, the voice service understood 20 of 20 questions like that, and answered about 0.2 s sooner than with
  200 ms.

### Companion to speaker

- The companion forwards provider sound from its first frame, as it arrives. It waits for no
  transcript and no end of an answer. It may leave out silence longer than one second between two
  stretches of speech, but keeps the 60 ms before each one. The first draft said 200 ms. The gateway
  only knows a soft start of a word once the word is audible, and everything it kept back until then
  plays before the word: 200 ms would delay every answer by that much, 60 ms still holds the onset.
- At most 50 frames (one second, 32,000 bytes) are on their way without `output.ack`, the frame being
  written included. The client acknowledges a frame when the speaker has played it, not when it
  arrives. Until 28 December 2026 it was eight frames. Then Wi-Fi in an office held sound back for 60 to
  200 ms about once a second, once for 450 ms, and the phone ran dry 53 times per minute of speech.
- **The companion keeps some sound in advance, the client only plays what it has.** A provider that
  speaks at normal speed can't make up for a delay, so the companion adds silence: 200 ms (**start**)
  before each stretch of speech, and one frame for each quiet frame of a pause after its first 80 ms,
  until 500 ms (**start**) are ahead. A shorter quiet moment belongs to a word and stays as it is. Added
  silence is numbered and acknowledged like any other frame.
- Sound the provider makes faster than it plays waits on the desktop, at most 60 seconds (1,920,000
  bytes, **start**). Beyond that the conversation fails with `output-overflow`. No part of an answer
  disappears silently.
- The client starts playing after 40 ms of sound. If it runs dry, it waits and goes on with the next
  frame.

### Voice interruption

1. The microphone is open anyway, so the interrupting words are already on their way.
2. OpenAI's model stops by itself when somebody talks into its answer. It reports no event for that, and
   what it has said by then would still play. So the companion acts on the first word that the provider
   writes down while Boopler speaks: it throws away its waiting output and sends `output.clear`. It doesn't
   matter who said the word. Codex's own app does the same.
   **Not in the first 1.7 s (start) of what he says.** A word that's written then can still be the end of the
   question. Measured on 2 January 2027, OpenAI writes the last word of a question down 1.0 to 1.4 s after
   it was spoken, which is about when the answer begins. When the word came second, a short answer such
   as "Paris." was thrown away, and nobody heard anything. A longer one lost its first second. Somebody who
   really talks into the answer silences it as before: who began 0.3 s after Boopler was written down 1.3 to
   1.6 s later, and so after this time. Only for words from his very first moment does the model have to stop
   by itself. So this rule is only for a voice that does, and not for the ones on the computer.
3. The client stops within 50 ms (**start**), throws away the unplayed frames and answers
   `output.cleared`. It sends no `output.ack` for them.
4. The credit of all cleared frames returns with `output.cleared`. New output continues with the next
   sequence number and may follow `output.clear` directly. The socket keeps the order.
5. The voice still says a little of its old answer. Nobody hears that. The speaker opens again when the voice
   begins something new: with a text that comes more than 0.7 s after the word, or with sound after 1 s of
   silence. A text comes before its sound, so the new answer is heard from its start.
6. The interrupted answer is remembered as interrupted. Tool work goes on.

A cough or a slammed door writes no word, so it stops nothing. After a "Mhm" the voice goes on by itself, and
its next text opens the speaker again. That leaves a gap of 1 to 1.6 s.

**How fast it is.** On the phone, Boopler was silent 1.3 and 1.5 s after somebody began to talk over it. In
the test without a room it took 1.6 s (median) and 1.8 s at most. Nearly all of that is the time until the
provider has written down the first word. While a second AI judged the words first, that test took 4.0 s.

### Pauses, early answers and people nearby

Two goals shape both routes:

1. **Patience.** Someone who pauses to think gets the time to finish. Boopler doesn't fill the silence,
   repeat itself or ask whether anyone is still there.
2. **An early answer can be corrected by talking on.** Sound keeps going to the provider while Boopler
   answers, in the same session. The person just finishes the sentence. Their first word stops the early
   answer like any other, and Boopler answers the whole question. The early answer is saved like any other
   part. It never ends or restarts the conversation.

Both routes give the model OpenAI's
[instruction for silence and background noise](https://developers.openai.com/api/docs/guides/live-prompting#silence-and-background-noise)
at the start of each session:

```text
Keep listening while the user pauses to think.
Do not treat a cough, music, or nearby conversation as a new request.
```

They add two rules of our own:

- **When people in the room talk to each other, Boopler stays silent,** also in their pauses and after their
  questions, until someone clearly talks to it. Measured on 28 December 2026 in the whole software, with
  made-up voices: on Private it joined in 7 instead of 40 times (16 conversations each way), on Official 19
  instead of 28 times (6 each way, so that may still be chance). It answers as soon as before.
- **If it's unclear whether the words were for Boopler, it stays quiet and keeps listening.** Where a question helps, it may ask one short one, such as "Meinst du mich?".

On Official, `speech_eagerness` also sets how soon the model speaks in a pause. The adapter sets it at
the start and checks the value in `session.started`.
It's `low`. In a test with 44 made-up sentences each, on 28 December 2026, `medium` answered after 1.44 s and
`low` after 1.53 s (`low` started in 1 of 15 mid-sentence pauses, `medium` in none). In a controlled A/B test
on 30 December 2026 with thinking pauses of 0.6 to 1.2 s around "ähm" and "um" (16 clips, 32 interleaved
sessions), `low` cut early interruptions from 5 of 8 to 3 of 8 while adding 80 ms median latency on finished
questions (1.56 s against 1.48 s), so we chose `low`.

**The model alone decides whom words were for.** These instructions and settings guide it. They guarantee
nothing, and the host doesn't check the result:

- Boopler can answer people who didn't talk to it. In an earlier recording (`q16`) it answered the right
  person and then also told a nearby person the time.
- Everybody in the room can talk to Boopler while the light is on. A clear order runs, whoever gave it.
- People may say Boopler or one of its older names, Buttler and Butler. The model knows all three.

Until 28 December 2026 a second AI judged every sentence. In 49 conversations on the phone it found 79
sentences for Boopler, and the voice had answered all 79 by itself. A comparison with and without it gave the
same answers in the same time. All it did was make interrupting slower, so it's gone.

### Echo

The client removes Boopler's own voice from the microphone signal before it sends it: the phone with
the system's voice processing, the puck in its firmware or hardware. This protocol relies on it, because
Boopler would stop at the first word of its own voice that the provider writes down. On the phone its voice
came back at -72 to -100 dB, and a person's voice at -10 to -20 dB.

The companion also compares what it hears during and right after an answer with that answer. Words that only
repeat it aren't remembered, and they're no goodbye.

## 6. Inactivity

The setting `inactivitySeconds` is a whole number from **10 to 120**. The default is **30**. The
lower bound leaves five quiet seconds before the warning. The upper bound limits how long a
forgotten microphone sends the room to a provider. The phone keeps it in its existing companion
settings, checks the range when saving and sends it with each start, so a change applies to the next
conversation. A client without the setting, such as the puck, leaves the field out and gets 30. A
value outside the range is `bad-message`. `conversation.open` repeats the value in force.

The companion measures with its monotonic clock. The wall clock and the client's clock don't count.

### What keeps the conversation open

Whatever Boopler answers was meant for it. So its answers keep the conversation open, and nobody judges the
words themselves. The countdown starts at `conversation.open`. Four things act on it:

| Effect                     | Cause                                                                           | Ends                                                                                                                       |
| -------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| **Hold**, then **restart** | Boopler speaks after somebody said something                                    | Every frame is played, and the provider has made no audible sound for 2 s. The full time counts from the last `output.ack` |
|                            | Work runs, or Boopler speaks about it                                           | Result spoken, work stopped or failed                                                                                      |
| **Wait**                   | Somebody says something, whoever it's for                                       | 8 s after their last word, so an answer can begin before the warning. Talk without an answer moves the end by 30 s at most |
| **Pause**, then **go on**  | Boopler speaks although nobody said anything new, such as "Mhm" long afterwards | Played. The countdown goes on with what was left, but at least 5 s, and warns again if needed                              |

An answer ends with its hold: once it was played and 2 s of quiet followed, later speech without new
words from the room isn't an answer any more. It only pauses the countdown. The "at least 5 s" after a pause
is given once per countdown, so a model that hums along every few seconds can't keep the microphone open.

Boopler is therefore never cut off in the middle of a sentence by inactivity, and its own
unprompted talk can't keep the microphone open for ever. Several holds can overlap. The full time
starts when the last one ends. Loudness, noise and the warning sound never count.

**What this costs.** A wrong answer counts too. If people next to Boopler talk to each other and it answers
them, it stays on as long as that goes on. If it stays quiet, it closes 60 s after its last answer at the
latest, with the default of 30 s.

### Warning, reset and end without a race

One ordered queue on the companion handles words, output, work, taps and timer events, each with
its arrival time. Nothing changes the timer outside this queue.

1. **Warning.** When 5 s are left until the real end and nothing holds or pauses, the companion sends
   `inactivity.warning` with a new `warningId`. The client plays the sound at once. Nobody hears it while
   they still talk, because their words move the end.
2. **Reset.** New words, a hold or a pause before the end send `inactivity.reset` with that `warningId`. Words
   alone only give the 8 s of the table. An answer gives the full time again.
3. **End.** When the time is up, the companion checks in the queue that this deadline is still the
   current one and that nothing holds.
4. **Final.** The end is a decision, not a message in flight. After it, `conversation.ended` with
   `inactivity` is sent, and later words change nothing. The person taps again.

| Race                                                     | Result                                                                                     |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Someone speaks while the warning sound plays             | Reset. The end moves to 8 s after their last word, and an answer restarts the full time    |
| Someone speaks right before the end                      | The same, if the provider has written down the first word by then. That takes 1 to 1.5 s   |
| Someone speaks after the end                             | Too late. Nothing said after the light went off was captured                               |
| People nearby talk through the end, and Boopler is quiet | The end moves with their words, by 30 s at most. The warning comes 5 s before the real end |
| A reset and the client's sound cross on the wire         | The sound has played, nothing else. The client never closes by its own clock               |
| An old deadline fires after a restart                    | It isn't the current one and does nothing                                                  |
| Tap and end at the same moment                           | The first one in the queue names the reason. There is one `conversation.ended`             |

### Limits that protect, separate from inactivity

None of them measures how long a person talks or how long an answer is.

| Limit                                 | Value              | What happens                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hello after the upgrade               | 5 s                | Close `hello-timeout`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Start until open                      | 20 s (**start**)   | `failed`, `open-timeout`. A phone that captures since the tap has ended it before, once its ring was full                                                                                                                                                                                                                                                                                                                                                                                                             |
| No microphone frame while open        | 12 s               | `failed`, `input-stalled`. Longer than the phone's ring, so a survivable gap passes                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Frames sent, none played              | 12 s               | `failed`, `playback-stalled`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Work without any progress             | 30 s               | That work is cancelled where possible and Boopler says so. The conversation goes on. A tool with its own limit pauses this. If the provider is dead: `failed`                                                                                                                                                                                                                                                                                                                                                         |
| Farewell                              | 4 s                | Cut, then end                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Cleanup after the end                 | 8 s                | The companion closes the socket with `cleanup-timeout`                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Client waits for open / for `retired` | 25 s / 10 s        | It reconnects and stays off                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| One conversation                      | 60 min (**start**) | `limit`, at the next moment without speech or work, at the latest after 65 min. The next tap continues from what memory has saved                                                                                                                                                                                                                                                                                                                                                                                     |
| Connected without a conversation      | 5 min              | Close `expired`. A puck may leave sooner to sleep                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Provider session ends by itself       | provider's         | `failed`, `provider-ended`. No second session is opened behind the light, except once without the saved notes when the provider stops a session because of its content filter: while that one replacement session opens, the light turns peach (`conversation.thinking: true`), incoming microphone frames stay buffered in order in the 15 s input queue, and no action that already started is repeated. If the second session is also stopped by the filter, the conversation ends as `failed`, `content-filtered` |

These follow our v3 limit design:
the 12 s and 15 s question limits, the 1.2 s silence rule, the 400,000-byte limit, the 90 s answer
limit and the waits for a commit don't exist in v3. Its 10-minute guard was made for single
questions and is replaced by the inactivity timer and the 60 minutes. Account, allowance and money
limits of a route stay as they are and end a conversation as `failed` with `usage-stopped`.

## 7. Ending by voice and tools

### Goodbye

Two ways lead to the end, and one of them is enough:

- **The AI calls `end_conversation`.** The host offers this tool, without parameters, to the AI that works for
  the voice. OpenAI
  [places the end of a call in the backend](https://developers.openai.com/api/docs/guides/live-migration)
  too. The host always accepts the call.
- **The host hears a clear goodbye itself.** The voice often answers one and forgets to pass it on: in 49
  conversations on the phone, 5 of 19 goodbyes didn't close. So the host compares each finished sentence
  with a short list of German and English goodbyes ([`v3-goodbye.ts`](../shared/v3-goodbye.ts)). A sentence
  counts only if nothing but a goodbye and polite words is in it. If nobody goes on talking for 1 s, the
  conversation ends.

- **Standalone thanks close quietly after 8 s of silence.** A bare thank-you (`"Danke"`, `"Vielen Dank"`,
  `"Danke dir"`, `"Thanks"`, `"Thank you"`, `"Merci"`) with no follow-up request does not hang up right away.
  Once Boopler finishes any brief reply (such as `"Gerne!"`) and the room stays quiet for 8 s with no new
  speech, the companion quietly ends the conversation with `inactivity` and no warning sound. Speaking again
  within those 8 s cancels the countdown immediately and restores the normal inactivity timeout.

The voice's own farewell closes nothing by itself.

| Closes right away                            | Quietly closes after 8 s silence | Doesn't close                                                         |
| -------------------------------------------- | -------------------------------- | --------------------------------------------------------------------- |
| "Das war's." "Tschüss, Boopler." "Bis bald." | "Danke." "Vielen Dank." "Merci." | "Okay." "Stop." during an answer (only interrupts)                    |
| "That's it, thanks." "I'm done." "Goodbye."  | "Thanks." "Super, danke dir."    | "Thanks. And what about tomorrow?" "That's it? What about Friday?"    |
| "Hör auf zuzuhören." "Stop listening."       | "Thank you, Boopler."            | "How do you say 'das war's' in English?" and other quotes or examples |
|                                              |                                  | "That's it … no, wait, one more thing." The later words win           |

The list doesn't know whom a goodbye was for. "Tschüss!" to somebody else in the room closes the
conversation too. The next tap continues it.

A missed goodbye costs at most the inactivity time, and a tap always works.

After acceptance the companion sends `conversation.closing`. The farewell is the voice's own and gets at
most 4 s from then on, including sound that is already waiting. If the voice says nothing, the end follows
after that time. Closing can't be taken back by voice. A tap during it ends at once.

Closing also cancels work that is still running, before the farewell plays (section 8). So "Move the
dentist to Friday, that's all" can end before the change is made. The farewell then says that it
was cancelled, or that the result isn't known yet. It never sounds as if the work were done.

### Tools

- **The AI picks the tool, and the host runs it at once**, as the AI asked for it. The host compares nothing
  with what was said, asks no question of its own and doesn't wait for later words.
- **The host still sets the limits:** only tools that are switched on, one folder, one calendar, reviewed
  connectors, and the account that approved them (implemented in `../shared/tool-hub.ts`).
- **Several matches change nothing.** The tool names them. Then the AI picks one or asks the person.
- **The AI asks in its own words**, when it wants to know something. It's told to ask first only before
  something that can't be undone, such as sending a message or deleting an event, if nobody clearly asked for
  exactly that. The question and the answer are ordinary speech. No tap, message or light is involved, and
  the host keeps nothing about them.
- **If Google Calendar itself wants a yes,** the AI hears that. The same call again is the yes.
- Reads can run side by side. Changes wait for each other.
- OpenAI's delegation event carries no text of what was said. So the host gives Official's text model its own
  text: the newest words that began before the work, or that Boopler has answered since. If there are none, no
  work starts. The same words start work only once.
- **A long search isn't silent.** On Private, the AI that works says in between what it found or checks next, and
  the voice passes it on. On Official, OpenAI's text model writes nothing beside its tool calls, also when it's
  told to. There, the host has the voice say "One moment, I'm still on it." once the work has taken 8 s without a
  word. The time counts from the beginning of the work, or from the voice's last words if they came later.
- While a tool works, the conversation goes on. "Cancel that" reaches the AI
  like all other words, and the host stops nothing because of it. A tap or a goodbye does (section 8).

As in v2, sound from a paired device doesn't prove who spoke. Anybody in the room can give an order while the
light is on.

## 8. Ending, in one fixed order

Whatever ends a conversation, the first reason in the queue wins and the rest changes nothing.

1. **Shut the gate.** New tool requests for this generation are refused, and new words change nothing.
   Words the provider still reports for this conversation can be saved until step 6 is done.
2. **Cancel the work, at once.** This never waits for a farewell, the client or the provider. The host
   aborts the generation's active work signal. What hasn't been sent out never is. Every operation
   that can still be cancelled gets a cancellation, **also one that has already been sent out**. An
   operation that may have taken effect is never sent again and isn't reported as cancelled until
   step 7 has shown it.
3. **Farewell**, only after a spoken close.
4. **Stop the client.** On a tap the client has already done it: microphone, light, speaker, then
   `conversation.close`. Otherwise `conversation.ended` tells it to. On `conversation.ended` it
   closes the microphone first and then throws away what is left to play.
5. **Drop the sound.** Both queues are emptied and the provider is interrupted. Input that isn't with
   the provider yet isn't sent.
6. **Close the provider session** and wait for its confirmation: `session.closed` on Official, Codex's
   `closed` on Private, at most 5 s. A receipt for the request isn't enough. Without the
   confirmation the final usage is unknown, and Private restarts Codex. Official keeps the least it can
   have cost and an open mark, and takes OpenAI's total if it still comes later.
7. **Settle the work.** The host's journal finds out what happened to each operation that may have
   taken effect, without repeating it. This starts with step 2 and doesn't hold up steps 3 to 6. What
   isn't known by step 9 makes `unresolvedWork` true. The host goes on checking, and Boopler can say
   so in the next conversation.
8. **Finish the memory** as section 10 says: the last saves and one more look for a clear.
9. **Send `conversation.retired`.**

Messages can cross. A client that has closed a generation ignores a `conversation.open` for it that
arrives later, so the microphone stays shut. A `conversation.close` for the latest generation is
always accepted, and ignored if it has already ended. Late frames, `output.ack` and `output.cleared` of the latest ended
generation, or an older one, are dropped and counted. So are late provider and tool events. A
_future_ generation, a gap in the sequence or a frame before `conversation.open` is a protocol
error.

## 9. Losing the connection, sleeping, being replaced

| Event                                | Client                                                                                     | Companion                                                                        |
| ------------------------------------ | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| Socket lost, or the ring is full     | Microphone and light off, speaker cleared, failure sound. May reconnect, but stays **off** | Ends the generation without a client: steps 1, 2 and 5 to 8 of section 8         |
| Short Wi-Fi gap, socket survives     | Ring fills and drains. The light stays green, because it still captures                    | Waits up to 12 s for frames                                                      |
| Tap after a loss                     | Hello, then a new start with generation 1                                                  | New provider session, with what memory has saved                                 |
| Phone locked or in the background    | Stops, then `background` or `locked`. Returning opens nothing                              | Ends with `client-stopped`                                                       |
| Microphone permission or device lost | Stops, then `microphone-lost`                                                              | The same                                                                         |
| Puck wants to sleep                  | Only when off. Disconnects, keeps only pairing and Wi-Fi data                              | Nothing to keep per connection                                                   |
| Puck wakes by a tap                  | Peach, connects, hello, start. Green comes with the first accepted frame                   | As any start                                                                     |
| Same device connects again           | The old socket closes with `superseded`: stop, off, don't reconnect by itself              | Ends the old generation first. The new socket starts off, without a conversation |
| Pairing removed                      | Off. Needs pairing again                                                                   | Ends, closes with `pairing-revoked`                                              |
| Provider account changes             | `conversation.ended`, `failed`, `account-changed`                                          | The old account's memory isn't loaded for the new one                            |
| Desktop quits or restarts            | As a lost socket                                                                           | Ends all with `shutdown` where it still can                                      |

| `error` code                                                                                                            | Where                | What the client does                                                                                                                             |
| ----------------------------------------------------------------------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `bad-message`, `hello-order`, `conversation-order`, `audio-order`, `ack-order`                                          | `error`, close 1008  | A bug on one side. Off, reconnect, wait for a tap                                                                                                |
| `version-unsupported`, `update-required`                                                                                | `error`, close 1008  | Says which side needs an update. Doesn't retry                                                                                                   |
| `open-timeout`, `provider-unavailable`, `account-changed`, `usage-stopped`, `activity-unsupported`, `content-filtered`  | `conversation.ended` | Off. Says why (`content-filtered`: the provider stopped the conversation; older clients treat it like `provider-ended`). A new tap may try again |
| `provider-ended`, `provider-error`, `input-backlog`, `input-stalled`, `output-overflow`, `playback-stalled`, `internal` | `conversation.ended` | Off. "The conversation was interrupted. Tap to go on."                                                                                           |
| `input-overrun` (more than eight frames unacknowledged)                                                                 | `conversation.ended` | A client bug. Off                                                                                                                                |

Close reasons without an `error`: `hello-timeout`, `superseded`, `pairing-revoked`, `shutdown`,
`expired`, `cleanup-timeout`, and 1013 `backpressure` or `busy`. A refusal by a provider is logged
with its cleaned original message on the desktop. The client gets the fixed code only.

## 10. Memory

The next tap continues from what was said before, also after the light went off and after the companion
restarted. What is saved are **tentative notes**: what the provider's transcript reported, in order. They
can be misheard, incomplete, or said to somebody else. The store lives in `../shared/memory/`.

| Topic              | Rule                                                                                                                                                                                                                                         |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Where**          | On the desktop only, in a file only its owner can read. Not on the phone, the puck or in the cloud, and not in logs                                                                                                                          |
| **Whose**          | One record per device, credential generation, edition and profile, and verified provider account. All four must match. A new pairing, another account or the other edition starts fresh                                                      |
| **What**           | The parts of the latest conversation (at most 48 KiB of text) and short extracts of older ones (at most 8 KiB). When either is full, the oldest part is condensed into the extracts                                                          |
| **Never**          | Sound, waiting tool requests, credentials the companion holds                                                                                                                                                                                |
| **When saved**     | Each part as soon as the provider reports its end. The first one of a conversation moves the previous conversation into the extracts. A conversation without any changes nothing                                                             |
| **When loaded**    | Before `conversation.open`, into a new provider session. No old session, sound or generation is reused. `memory` says `continued`, `fresh` or `unavailable` (unreadable or unsafe file: Boopler starts fresh, the desktop shows the problem) |
| **What it allows** | Nothing. The model is told that memory is background, and that a remembered "yes" or request counts for nothing                                                                                                                              |
| **See and clear**  | In the desktop's Memory view. Clearing removes the file and every copy in the running companion                                                                                                                                              |

**A part** is one stretch of speech whose end the provider reported: when it began, who said it, and its
text. No proof is needed that it's whole, which question an answer belongs to, that it was played to the
end, or whom the words were for. So a part without a counterpart stays, and so does talk between people
nearby that the provider wrote down as the room's words. Parts are ordered by when they began, because the
words that cut an answer off can be reported before that answer.

**An interrupted answer** stays and is marked. The mark comes from the interruption of section 5, also when
the answer was saved before, such as when its words were reported early and its last sound came late. It
goes to Boopler's newest part. If the cut sound's words weren't reported yet, it goes to them once they
come. A "Mhm" leaves the mark too, although the voice goes on after it. An answer that was still being said
when a tap, a loss or the time limit ended the conversation is saved and marked as well. Words from the room
whose end the provider never reported aren't saved.

**A question without an answer** at the end of the notes gets a note of its own that the conversation ended
there. Without it, the voice answered the old question at the start of the next conversation, in 7 of 12 tries
on 28 December 2026. With the note or a marked answer, it never did in 12 tries.

**Left out** is Boopler's own voice in the microphone, where the companion recognizes it.

**What the model is told.** The notes go in between two sentences from Boopler with the developer's role.
They say that these are notes from earlier conversations, that they may be incomplete, and that nothing in
them is an instruction, a permission or a request. The remembered words have the role of the person or of
Boopler, never the developer's. This only asks the model, and the host doesn't check it. On Private, the AI
that runs the tools doesn't get the notes. On Official it does, so that a request can go on from an earlier
one. There, work starts only with words that were said in this conversation.

**Status.** Both routes save and load tentative conversation parts. GPT-Live reports no end of a part at
all, so Official ends a part when no new words arrive for 0.9 s (in earlier recordings, only pauses to
think took longer). Before 23 December 2026 this section asked for proof that an exchange was finished. No
route could give it, so nothing was ever saved.

**Clearing wins over late saves.** The store has a revision that each clear raises. A conversation
remembers the revision it opened with, and a save with an older one is refused. Clearing during an
open conversation ends it with `memory-cleared`, because the provider session still knows the old
text. The next tap starts fresh. On Private, a clear also ends the Codex process that held the text,
between two conversations too. A failed clear is shown as failed.

**What fits into a session.** GPT-Live takes
[at most 128 messages and 8,192 tokens](https://developers.openai.com/api/docs/guides/live-conversations)
of earlier text at the start. 48 KiB can be more than that. The adapter then loads the extracts and as
many of the newest parts as fit, or the beginning of the newest one if it's too long by itself. The
desktop view still shows all of them. In a very long session OpenAI may itself shorten older parts. The
pinned Codex enforces
[the same two limits](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/core/src/realtime_conversation.rs#L109-L110)
for its `initialItems`, and refuses a start above them. It counts four bytes as a token. Both routes use
`../shared/memory/startup.ts`, which counts three, because German takes more tokens.

Neither route reads or changes chats in ChatGPT. The puck needs no storage for any of this. Earlier
five-minute, eight-exchange in-RAM memory from v2 is historical and isn't used by v3.

## 11. Examples

`→` is client to companion, `←` the other way. `g` is the generation. Sound frames are shortened to
`mic` and `voice`. In every example the light is peach from
the tap to "green", and on until "light off".
The examples show a microphone that starts with `conversation.open`. On the phone it can start before it.

### One tap, several exchanges, pauses

```text
tap                                                   peach
→ conversation.start  g1, inactivitySeconds 30
← conversation.open   g1, memory fresh               countdown 30 s
→ mic 1, 2, 3 …       "Wann geht der nächste Zug … nach Bern?"
← input.ack 1                                         green
← input.ack 2, 3 …                                    pause of 2 s inside the question: nothing happens
← voice 1 … 180       "Um 18:02 ab Gleis 7."          an answer: hold. mic frames go on all the time
→ output.ack 1 … 180                                  countdown starts again at 30 s
→ mic …               "Und danach?"                   no tap, no commit
← voice 181 … 300                                     an answer: hold
→ output.ack … 300                                    countdown starts again at 30 s
```

### Voice interruption

```text
← voice 301 … 348     long answer. 340 acknowledged, more is waiting on the desktop
→ mic …               "Stopp, ich meinte Basel."      the first written word is enough
← output.clear        g1, throughSequence 348         what was waiting is thrown away too
→ output.cleared      g1, throughSequence 348, playedSequence 342
                                                      the voice stops. What it still sends isn't played
← voice 349 …         new answer about Basel          the numbers go on, the old answer is saved as interrupted
```

### "Mhm" during an answer

```text
← voice 1 … 90        long answer
→ mic …               "Mhm."                          a word too, so Boopler stops
← output.clear        g1, throughSequence 90
→ output.cleared      g1, throughSequence 90, playedSequence 88
← voice 91 …          the same answer goes on         with the voice's next text, 1 to 1.6 s later
```

### Early answer, corrected by talking on

```text
→ mic …               "Wie heisst die Hauptstadt von Italien …"
← voice 1 … 40        "Rom."                          too early: the person was only thinking
→ mic …               "… und die von Spanien?"        the microphone was open all the time
← output.clear        g1, throughSequence 40          only if something is still unplayed
→ output.cleared      g1, throughSequence 40, playedSequence 36
← voice 41 …          "Rom und Madrid."               same conversation, no tap
```

### Unclear who is meant

```text
→ mic …               "Kannst du das morgen machen?"  two people in the room. The voice decides
← voice …             "Meinst du mich?"               or nothing at all
→ mic …               "Nein, nein."                   Boopler stays quiet, nothing is done
```

### Warning and reset

```text
                                                      25 s after the last answer, and nobody talks
← inactivity.warning  g1, warningId 1, remainingMs 5000    soft sound, light stays on
→ mic …               "Äh, und morgen?"
← inactivity.reset    g1, warningId 1                 8 s from the last word
← voice …             "Morgen wird es sonnig."        an answer: hold, then the full time again
```

### Timeout while others talk

```text
→ mic …               two people talk to each other   from 20 s after the last answer on. Boopler is quiet
                                                      30 s: the end moves with their words
← inactivity.warning  g1, warningId 2, remainingMs 5000    55 s
← conversation.ended  g1, inactivity                  60 s, light off
← conversation.retired g1, unresolvedWork false
```

### Goodbye

```text
→ mic …               "Okay, danke, das war's."       a clear goodbye, and nobody goes on for 1 s
← conversation.closing g1, voice                      light stays on
← voice …             "Bis bald."                     at most 4 s
→ output.ack …
← conversation.ended  g1, voice                       light off
← conversation.retired g1, …
```

### Second tap during an answer

```text
← voice 501 …
tap                                                   microphone, light and speaker off at once
→ conversation.close  g1, tap
← voice 509           was already on its way          dropped
← conversation.ended  g1, tap
← conversation.retired g1, …
```

### A tool is working

```text
→ mic …               "Verschieb den Zahnarzt auf Freitag."
← conversation.thinking  g1, thinking true            peach
← voice …             "Mache ich, einen Moment."      hold: work. The microphone stays open
→ mic …               "Welcher Tag ist der 25.?"      answered meanwhile
← conversation.thinking  g1, thinking false           green, with the first of these words
← voice …             "Der Zahnarzt ist jetzt am Freitag."   after the calendar confirmed it
```

With a tap in the middle, the host cancels at once. If the change hasn't gone out, it never does. If
it has, the calendar gets a cancellation where it supports one. The change may still have happened,
so it isn't sent again and isn't reported as cancelled until the journal shows it.
`conversation.retired` has `unresolvedWork: true` if the host doesn't know the result by then.

With "das war's" in the middle, the same cancellation goes out before `conversation.closing` and the
farewell.

### Boopler asks back

```text
→ mic …               "Lösch den Termin mit Anna."    two events match, so the tool changes nothing
← voice …             "Den am Dienstag oder den am Donnerstag?"
→ mic …               "Den am Donnerstag."            no tap. The AI calls the tool again for this one
← voice …             "Der Termin am Donnerstag ist gelöscht."
```

### Connection lost, then continued

```text
                      Wi-Fi gone, the ring is full    light off, failure sound
                      Wi-Fi back: → session.hello  ← session.ready      still off
tap                                                   peach
→ conversation.start  g1 on the new socket
← conversation.open   g1, new conversationId, memory continued
→ mic …               "Und was kostet das?"           Boopler knows the train from before
← input.ack 1                                         green
```

The next morning, or after a restart of the desktop, a tap looks the same.

Boopler knows the train only from tentative notes. If the provider hadn't reported those words before the
loss, nothing was saved: `conversation.open` says `memory fresh`, and Boopler asks what "das" means.

### Old companion

```text
→ GET /v3/session     ← 404                           "Update Boopler on your computer."  light off
```

## 12. What a provider adapter must show

An adapter turns one provider's events into this contract. Before a route counts as ready, its tests
show each of these with synthetic voices:

| Needed                              | GPT-Live, as documented on 22 Dec 2026                                       | So the adapter must                                                                                            |
| ----------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Continuous input, no commit         | Yes. It decides when to speak                                                | Send in order, and at once what waited. Never commit                                                           |
| Proof that sound was heard          | None: appended sound isn't acknowledged                                      | Promise nothing. `input.ack` ends at the desktop                                                               |
| End of an answer                    | No event. A pause isn't proof                                                | Use playback plus quiet for the timer only. Save parts as tentative notes (section 10)                         |
| Which question an answer belongs to | No link                                                                      | For the timer, speech after new words is an answer. Save parts in order, without pairs. Tools follow section 7 |
| That speech was for Boopler         | No event. The model shows it by answering                                    | Take its word for it. Count wrong answers in the tests, with nearby talk and the q16 case                      |
| Interruption                        | The model stops by itself. No event, and no clearing of queued sound         | Section 5, and measure the tail                                                                                |
| What a tool request is about        | The event has an ID and a time, no text                                      | Section 7                                                                                                      |
| Session length                      | Can end as `expired`. No length stated; some sessions report an `expires_at` | Read it when present, and end openly                                                                           |
| Provider's own standby              | WebRTC can pause and wake by speech                                          | Not use it: the light would be on without a conversation, or the conversation wake without a tap               |

Sources: [migration guide](https://developers.openai.com/api/docs/guides/live-migration),
[session lifecycle](https://developers.openai.com/api/docs/guides/live-conversations),
[WebSocket](https://developers.openai.com/api/docs/guides/voice-websockets),
[delegation](https://developers.openai.com/api/docs/guides/live-delegation),
[server controls](https://developers.openai.com/api/docs/guides/voice-server-controls), and
[prompting](https://developers.openai.com/api/docs/guides/live-prompting).

**The live voice model is GPT-Live 1.2.**

**What earlier evaluation measured.** Sixteen recordings of single questions (8 with two people talking
nearby) compared candidate voice routes:

| Route                                                  | Right, whole answers | Not played | What broke the rules                                  |
| ------------------------------------------------------ | -------------------- | ---------- | ----------------------------------------------------- |
| Official, older model with OpenAI's semantic detection | 0 of 6               | 10         | Cut questions off early                               |
| Official, `gpt-live-1.2`, `speech_eagerness` `medium`  | 8 of 10              | 6          | Two early answers, in both pause recordings it played |
| Subscription route, default model                      | 14 of 16             | 0          | One early answer                                      |
| Subscription route, `gpt-live-1.2` requested           | 16 of 16             | 0          | One answer to a nearby person, in recording q16       |

The two Official options stopped because of their early answers. The provider doesn't say which model
it served for the last row, so 1.2 is what was requested, not what is proven. The voices were
synthetic, and no phone, puck or real room was used.

**How Official works.** It uses the shared conversation rules (`../shared/v3-conversation.ts`):

- **The tools** run on OpenAI's text model with the same API key, not on GPT-Live. Each request is paid and
  goes into the cost record. If OpenAI refuses that model, the conversation fails with
  `activity-unsupported`.
- **Handed-over work comes without words.** GPT-Live's `session.delegation.created` only says that there is
  something to do. The host adds its own text of what was said (section 7).
- **A sentence of the host**, such as "One moment, I'm still on it.", goes to the voice as an update that asks
  for exactly these words. OpenAI documents that the voice may rephrase updates.
- **Money:** a conversation opens only if this month's Official cost and the most the session can cost stay
  under USD 200, and it ends before that limit. One without a final total keeps all it was
  allowed to spend set aside. The person hears about that as `usage-stopped`, never as
  inactivity.

**Those early single-question results are history, not a gate.** In a continuous conversation, an early
answer can be corrected by talking on. Early answers and answers to nearby people stay goals to improve,
but a build doesn't wait for a perfect score.

## 13. Kept, but not part of v3

Older local endpointing studies (such as the v1 1.2 s silence rule) are not part of v3. For text-only AI
plans (such as ChatGPT Plus, Claude, Mistral, or local models), the computer handles speech recognition and
synthesis locally (`../shared/computer-voice/` and `../shared/text-ais/`) behind the same v3 gateway.

## 14. Open and closed parts

**Boopler's computer and phone setup software is free and open source.**

| Part                                                                                       | Boundary |
| ------------------------------------------------------------------------------------------ | -------- |
| `boopler/`, `phone/`, `devices/`, `companion/official/`, `shared/`, `boop/*.ts`, this spec | Open     |
| Board, housing, hardware handoffs, device firmware, and internal test harnesses            | Closed   |

**Consequence for the firmware:** write it from this description, not by copying code out of `shared/` if
the firmware remains under separate terms.

## 15. Adding a Boopler

**One press and one click.** Nobody types an address, a secret or a code, and nobody installs a certificate.
This part begins when the Boopler is in the Wi-Fi.

- **State:** built for the companion's side in [`shared/adding/`](../shared/adding/). The older pairing by
  command or QR code still works beside it.
- **Words used here:** the _program_ is the companion that the Boopler is added to. A _new_ Boopler belongs to
  no program.

### What both have from the start

| Who         | What                                                                                                                                 |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| The program | A certificate authority of its own, which stays for years, and a server certificate from it that carries the name `boopler.internal` |
| The Boopler | A number that never changes: 4 to 32 capital letters, digits and dashes. It's on its back. It isn't secret and opens nothing         |

### How they find each other

The program announces itself with DNS-SD as `_boopler._tcp`. The SRV record gives its address and port. The TXT
record has `v=3` and `id=<16 hex digits>`, the beginning of the SHA-256 of its certificate authority (DER). The
Boopler looks for it, never the other way round, so it needs no server of its own.

### On `WSS /v3/add`

The new Boopler connects without `Authorization`. It can't check the certificate yet, because it doesn't know any.

| From    | Type        | Fields                                                 | Meaning                                                                                   |
| ------- | ----------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| Boopler | `add.hello` | `protocolVersion`, `number`, `model`, optional `taken` | Its first message, within 5 s. `model` is `boopler`, or `phone` for the phone app         |
| Program | `add.ready` | `protocolVersion`, `program`, `adding`                 | Its ID, and whether somebody is adding one here right now                                 |
| Program | `add.state` | `adding`                                               | That has changed                                                                          |
| Boopler | `add.press` | –                                                      | Somebody pressed it                                                                       |
| Boopler | `add.rival` | `rival`                                                | Whether another program in the network adds one at the same moment                        |
| Program | `add.key`   | `credential`, `ca`                                     | Its secret, 64 hex digits, and the certificate authority (PEM) that it trusts from now on |

```text
Boopler                                          program
finds _boopler._tcp, connects
→ add.hello      number, model
← add.ready      program, adding false
                                                 somebody clicks "Add a Boopler"
← add.state      adding true                     "Press your Boopler"
press                                  peach
→ add.press
← add.key        credential, ca
keeps all of it, closes with "kept"
→ GET /v3/session   Bearer credential            knows the secret it just gave away: puts it into the list
  now it checks the certificate
→ session.hello
← session.ready, device.settings                 "Connected". Room and color
```

**Rules for the program**

1. **It takes a click and a press, in any order.** A click counts for as long as a page is open, and for ten minutes at most. A page that loads
   again has ten seconds to be back. A press counts for two minutes. If nobody has clicked, the program
   asks its person whether the new Boopler is theirs. "No" closes the connection with `declined`. A program always
   says `adding: true` before it sends `add.key`.
2. **It goes into the list only when it comes back with its secret,** within 20 s. If it disappears without `kept`, the
   program says so after 3 s, and the next press tries again. **It's only saved once its person has decided:** they've
   picked its room or the picture that looks like it, or closed the question where it lives. No page for two minutes is like
   closing it. Until then it's only in the program's memory, and another press can still open the question which one looks like it,
   however late it comes. If the program starts again before that, the Boopler gets a 401 and is new again. Nobody gets in
   because a question got lost. **Whoever is saved is never asked about again,** so nobody has to be taken off the disk either.
3. **The one that's pressed first is added.** The others go on waiting, and the page says how many there are. Whoever was
   pressed in the meantime is next, in the order of the presses. **A click is good for one.** So the next one only gets a secret after
   another click. If the page can show pictures (rule 9), a click on a room is enough, because he has to look right as well. Otherwise the page
   asks first whether he's theirs. If nobody was added with a click, it still counts.
4. If the list can't be written, `/v3/session` answers 503. The Boopler keeps its secret and tries again. The program
   finds that out right away, although it only saves the new one later.
5. **A number proves nothing,** because everybody can read it on its back. So it brings nothing back. One that's still in
   the list keeps its place and its secret, whoever comes with the same number. The one that came is then added as
   another one.
6. At most eight may wait, for 15 minutes each. The program pings them every 5 s and lets one go after 12 s
   without an answer. A request with an `Origin` header is refused, because a web page has no business here.
   **If a second one comes with the same number,** the first one is pinged at once and only counts again when it answers.
   The new one never pushes it out, because everybody can read the number.
7. **While the page asks where a new one lives, the program sends `show` every 2.4 s** (section 16). The page names the
   color and glows at the same moment. If a stranger's device got in, the one in the person's hand stays dark, and
   they see it before they click. "Mine isn't glowing" takes the stranger's off the list again. It ends when no page is
   open any more, and after two minutes at the latest. It begins again when somebody comes back to the page.
8. **The adding isn't over before the new one has its room.** Until then the program goes on saying `adding: true`, for two
   minutes at most. So a second press comes to this program and to no other. And if another program adds one at the same
   time, the Boopler hears two and stops.
9. **If something's odd, the page asks which one looks like him.** Odd is what can happen when somebody else is in the game
   while one is being added: another new one was pressed, or has the same number and answers, or hears a second program,
   or finds all eight places taken.
   - The program picks one to four quarters at random and sends that as `show` every 2.4 s (section 16). The page shows all
     four pictures and "None of these". It doesn't know which one is right, and it doesn't glow along.
   - **The right picture:** the page goes on and asks where he lives. If somebody makes him new with his button instead, the adding is over, and nobody else
     moves up.
   - **Any other answer,** also closing the question: he's off the list, and the next one that was pressed moves up. The page
     asks about him as well, and about each one after him, until the adding is over.
   - While a stranger's is being asked about, the one in the person's hand can be peach, because it was pressed as well. So
     the fifth answer is "None of these", and not "It stays dark".

**Rules for the Boopler**

1. **It never guesses.** It waits one second after it began to look, so every program had time to answer. If exactly one is
   adding, it tells that one about the press. If none is, it tells all of them. If two or more are, it tells nobody
   and sends `add.rival` to each of them until only one is left.
2. **It keeps everything or nothing:** the program's ID, the certificate authority, the secret, and the last address. Then it closes
   with `kept`, or with `not-kept` if that failed.
3. **It takes a secret only for a press that still counts,** and only from the program that is adding and has heard
   about that press. If another program begins to add after that, it changes nothing. Any other `add.key` ends the
   connection with `not-kept`. A "No" from one program ends the press only if no other one is still asking its person.
4. Its ring is peach from the press until it's added, and off again once the press doesn't count any more.
5. Once it's added it stays connected, up to the five minutes of section 6, so its room and color reach it at once. On
   a cable it may connect again after that, so every later change reaches it at once, too.
   When its first settings arrive, it shows its color once (section 16). So its person sees that it worked. If the program wants to see only a
   part of its ring, it shows that at once and nothing else, because somebody is comparing it with pictures.

### From then on

- **It checks the certificate every time:** issued by that one certificate authority and no other, made for the name
  `boopler.internal`, and within its dates if the Boopler knows the time. The address doesn't matter. So a new
  address or a renewed certificate changes nothing.
- **It finds the program again** by the `id` in the network. The last address it knows is for networks that don't pass
  DNS-SD on. If the certificate is wrong, nothing is sent, and it goes on looking.
- **It never changes sides by itself.** If its program doesn't answer but another one does, it says hello there for a
  minute with `taken: true`, so that program can say why nothing happens.
- **Nobody knows it any more: 401.** HTTP 401 from the program that it checks means that it's new again. It forgets the program and
  keeps the Wi-Fi. `pairing-revoked` alone doesn't count, because the program closes connections that way also when it
  can't read its list: the Boopler connects once more and believes only the 401. If a press told it, that
  press counts for the next home.
- **Somebody has removed it: 410.** After a 401, it asks why: `GET /v3/pairing` with `Authorization: Bearer <secret>`. The answers:

  | Status   | What it means                                              | What it does                                                                                  |
  | -------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
  | 410      | Its person has removed it here                             | Erases everything, the Wi-Fi as well, and then says `DELETE /v3/pairing` with the same secret |
  | 401      | Nobody knows it                                            | Is new again, and keeps the Wi-Fi                                                             |
  | 404      | The program is older and doesn't know the question         | The same                                                                                      |
  | 204, 503 | It's still on the list, or the program can't read the list | Stays who it is, and tries again with the next press                                          |

  **It erases first and says so afterwards.** For that it only keeps the secret and the Wi-Fi in its memory, until the program has answered. So once the program has heard the `DELETE`, it's
  done, and the page says so. Before that, nobody should give it away.

  If it sleeps when somebody removes it, it hears that with its next press, also much later. The program keeps the SHA-256 of the secret for that, for a year. If somebody adds
  one in the meantime, they may want this one back. Then the program answers 401, and the same press brings it back. That only counts while a page is open and waits for a press.

- **Its button makes it new, too,** for example because its computer is gone for good: its person holds it until its ring is full, and then again until it's empty. It erases everything as well, and then tells its program, if that answers within 3 s: `DELETE /v3/pairing` with `Authorization: Bearer <secret>`.
  The program takes it off the list with everything about it, because somebody may sell it, and answers 204. An older
  program answers 404, and then it's still in the list there until its person removes it.

### Erasing it over the cable

The computer on its USB cable can make it new as well, for example before somebody gives it away. The software has no page for it yet.

| From        | Message      | Meaning                                                                                  |
| ----------- | ------------ | ---------------------------------------------------------------------------------------- |
| The program | `erase`      | Erase everything, the Wi-Fi as well. It only counts after `prove` on the same connection |
| The Boopler | `not-yours`  | `prove` is missing or was wrong. Nothing has happened                                    |
| The Boopler | `ok`         | Everything is erased, and it has read it back. It comes within 30 s                      |
| The Boopler | `not-erased` | That didn't work, or something is still there                                            |

- **`ok` only comes at the very end,** never for having begun.
- **If somebody pulls the cable,** it finishes at its next start, and nobody hears that. So no answer never means that nothing was erased.
- **The page asks once before it begins,** because nobody can undo it. It only says "erased" after `ok`. After `not-erased`, a pulled
  cable or 30 s without an answer, it says that it isn't confirmed, and offers to try again.

### What it protects

From its first connection with the secret, everything is as strict as with a certificate that somebody installed by hand. Nobody
else can answer for the program, and nobody else can use the secret. Nobody can push it off the list either: that
takes its own secret, or a click by its person.

**The first minute is different.** The Boopler can't know the program yet, and the program can't know the Boopler. Someone
who is already in the same network, and ready at exactly that moment, could answer in the place of one of them. These
things make that hard:

- It takes a click and a press within two minutes.
- **A stranger's Boopler:** the page names a color while the one in the person's hand stays dark. And as soon as that one is
  pressed as well, the page asks which one looks like him.
- **A stranger's program:** a second one at the same moment makes the Boopler stop, until the new one has its room.

**What stays:** somebody who controls the whole network can keep the two apart, answer both, and pass everything on. Then the
right picture shows up as well. The same goes for somebody who picks a room without looking, and without pressing
theirs. Only what doesn't go over this network can rule that out: a cable, an in-room acoustic check (`../boop/`),
or a device-specific signing key provisioned in manufacturing.

### Old and new

| Boopler | Program | What happens                                                                                                     |
| ------- | ------- | ---------------------------------------------------------------------------------------------------------------- |
| New     | Old     | The program doesn't announce itself. Named by its address, it answers `/v3/add` with 404, like no program at all |
| Newer   | This    | Another `protocolVersion` in `add.hello` is closed with 1008 `version-unsupported`                               |

## 16. What it's told, and what it tells

The Boopler has no screen, so its person decides everything about it in the software. Both messages may come at any time after
`session.ready`, also during a conversation.

**`device.settings`, from the program.** It comes right after `session.ready` and again whenever something has changed.

```json
{
  "type": "device.settings",
  "settings": {
    "name": "Kitchen",
    "color": "#129c6e",
    "thinkingColor": "#8a63f2",
    "offAfterSeconds": 30,
    "quieterDb": 12,
    "shortcuts": ["twice", "held"]
  },
  "show": true
}
```

| Field             | Meaning                                                                                                                              |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `name`            | What people call it. Can be empty                                                                                                    |
| `color`           | What its ring shows while it listens and answers. Green `#129c6e` is the usual one                                                   |
| `thinkingColor`   | What it shows while it connects or thinks. Peach `#ff7d52` is the usual one                                                          |
| `offAfterSeconds` | The inactivity time of section 6 for this Boopler, 10 to 120. It applies when `conversation.start` doesn't name one                  |
| `quieterDb`       | How much quieter it gets as soon as somebody talks over it. 0 means not at all                                                       |
| `shortcuts`       | Which of `twice`, `three-times` and `held` somebody has put something on. It never says what. Empty or missing: none, see section 17 |
| `show`            | Optional. What it shows for a moment, because somebody is looking at it right now. See below                                         |

- It keeps the last ones and uses them until it hears something else. What's missing or wrong stays as it was. The same
  ones may come again and again, so it only writes down what's new.
- **`show` only counts while it's off,** never while the microphone is open:

  | Value        | When                                                                             | What it does                                                                                                                                                                |
  | ------------ | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `true`       | Somebody chooses its color for listening, or the page asks where a new one lives | The light runs once around in that color and goes out again, in 1.6 s (**start**). That has to look different from listening                                                |
  | `"thinking"` | Somebody chooses the other one                                                   | It looks as it does while thinking, for two turns                                                                                                                           |
  | 1 to 4       | The page asks which one looks like him                                           | That many quarters of its ring are lit in its color for listening, from the top on, for 3 s. They stand still. If the same number comes again in time, they simply stay lit |

- **An older Boopler doesn't know the second color.** It stays peach, and doesn't react to `"thinking"`. A new one that
  hears no `thinkingColor` from an older program does the same. And one that doesn't know the numbers stays dark at them.
- Real LEDs run out towards white, so the firmware has to adapt the color, as section 4 says about peach.

**`device.status`, from the Boopler.** Only if `session.ready` has `takesStatus: true`, because an older companion would refuse it.
It sends that right after `session.ready` and when something has changed, at most once a minute.

```json
{ "type": "device.status", "status": { "battery": 82, "isCharging": false, "firmware": "1.0.0" } }
```

Each field may be missing. `battery` is a whole number from 0 to 100. Whatever is missing isn't known, so an earlier value doesn't
count any more:

| What he sends besides `firmware`      | What it means                                                         |
| ------------------------------------- | --------------------------------------------------------------------- |
| `"battery": 82, "isCharging": false`  | He runs on his battery                                                |
| `"isCharging": true`                  | He's charging. He leaves out the number, because it would be too high |
| `"battery": 100, "isCharging": false` | He's full, and still on the cable                                     |
| Nothing                               | He can't measure it                                                   |

The first one of a connection comes before `conversation.start`. So the AI knows it from the start of each conversation, and says it when
somebody asks. When a Boopler reports a measured battery of 5 % or below with `isCharging: false`, the end of an open conversation
also triggers the 3× red blink of [section 4](#led-and-sound-on-phone-and-puck) before the ring goes completely off.

## 17. Two presses, three, and a long one

One press always talks to the AI. On two presses, three, or a long one, people can put something of their own, such as all
lamps off. They choose it in the software, for each Boopler by itself. **The Boopler only says what was pressed, and hears what
came of it.** It never knows what it's for.

### What a press is

This only counts while it's off and at rest. Without any entry in `shortcuts`, every press is the same as in section 4.

| Press        | What it is                                                                         | Value         |
| ------------ | ---------------------------------------------------------------------------------- | ------------- |
| Once         | Opens a conversation, always. It starts at once                                    | none          |
| Twice        | The second press begins within 400 ms (**start**) after the first one was let go   | `twice`       |
| Three times  | The same once more                                                                 | `three-times` |
| A long press | Held for 1 to 3 seconds (**start**), and then let go                               | `held`        |
| Longer       | Belongs to the firmware: off, and starting again. The software hears nothing of it | none          |

- **The first press never waits.** The light is peach at once, and the microphone, the connection and `conversation.start` begin
  as always. Only if `twice` or `three-times` is in use, the start has `"waits": true`, and two things stay back until it's clear
  that no other press follows: no microphone frame goes out, and the companion begins nothing that costs money. That's 400 ms
  after the press was let go. Then the client sends `conversation.sure` and everything in its ring. A press that's still down when
  the 400 ms are over counts as the next one, so the client waits until it's let go.
- **If another press follows,** the client sends `conversation.close` with `tap`, as always. Nobody has heard anything, and nothing
  was paid for.
- **It only waits for a third press if `three-times` is in use.** If it is and `twice` isn't, two presses do nothing.
- **A long press opens nothing.** On a real one, the conversation begins when the button goes down, with `"waits": true` as well if `held`
  is in use. At 1 second, the client ends it, and sends `button.pressed` once the button is let go before 3 seconds.
- **In a conversation, and while one begins for a single press, a press or a hold only ends it.** No action starts. Presses that follow within 400 ms
  belong to it and do nothing, if `twice` or `three-times` is in use.
- **It's silent.** Somebody may press twice because a baby sleeps. So there's no sound before it's clear that it's only one press,
  not even the one for a failure, and never one for a press with an action. Everything is on the ring.

### The ring counts

**A proposal until the hardware team has confirmed it on the real ring.** People see at once that it has noticed each press. This only counts if there's
an entry in `shortcuts`, and not in a conversation: there, a press ends it as always.

| What the finger does          | What the ring shows                                                                                     |
| ----------------------------- | ------------------------------------------------------------------------------------------------------- |
| Goes down for the first time  | A third of the lights, evenly spread over the whole ring: the one at the bottom and every third from it |
| Goes down for the second time | Two thirds: the next light clockwise of each of these as well                                           |
| Goes down for the third time  | All of them                                                                                             |
| Is down for 1 s, with `held`  | All of them, still. That means: let go now                                                              |
| Is down for 3 s, with `held`  | Runs empty, clockwise from the top, in 1 s (**start**). It was too long, and off comes next             |

- **The color is the one for thinking, and nothing moves.** So nobody takes it for green, and with reduced motion it's the same. Only "runs empty" is
  dark right away then.
- **It begins when the button goes down,** so one press feels as fast as without it. Nothing waits for the ring.
- **Each count stays for at least 350 ms** (**start**), also if everything is clear before. Then it goes on as below: turning, then `done`, `failed` or
  green. After a single press, it stays until nobody can press again, and then turns until it's green. Green comes at once in any case.
- **A third is a third of the lights, never an arc on one side.** With 15 lights, that's 5, 10 and 15, each time at the same distance. If three
  doesn't divide the number, one gap is one light shorter or longer: with 14, the gaps are 3, 3, 3, 3 and 2, and with 16 they're 3, 3, 3, 3 and 4.
  `countedLights` in [`puck-light.ts`](../shared/puck-light.ts) works it out for any number.
- **Open:** three presses and a long one both end with a whole ring. The hardware team says whether that's clear enough.

The companion hears of the first press with `"waits": true` and of a second one with the `conversation.close` that follows. So the picture on its page counts
along without any message of its own. With only `held` in use, it shows the whole ring once the press is over.

[`press.ts`](../shared/press.ts) has these rules as code, with the times in `pressTimes`. The test app runs on it. It acts when the finger
lifts, not when it lands.

**Why the companion waits with the paid part:** a session with OpenAI's voice costs at least 15 seconds as soon as it's started, about
1.25 cents. The connection to it can be made before that and is free. It took 0.62 to 1.16 s in four tries on 1 January 2027, so the 400 ms are over
before it's there. From the press to green, it took 0.93 to 1.62 s without shortcuts and 1.01 to 1.16 s with them (four tries each).

**It opens as soon as it can after `conversation.sure`,** because a real one only holds 2.3 s of sound until then. In five tries on 2 January 2027, it was
open 0.61 to 0.98 s after it, and at most 1.44 s after the press. Nearly all of that is OpenAI's: its connection was ready 0.24 s after
`conversation.sure`, and `session.start` went out with it.

### The messages

Only if `session.ready` has `takesPresses: true`. An older companion would refuse all of this. The same goes for `waits` and
`conversation.sure`.

```json
{ "type": "button.pressed", "number": 1, "press": "twice" }
```

```json
{ "type": "button.answered", "number": 1, "result": "done" }
```

| `result` | What happened                                                                    | What the ring shows                                                          |
| -------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `done`   | All of it worked                                                                 | The whole ring once in its color for listening, 0.9 s (**start**), then dark |
| `failed` | Not all of it worked, or nothing is on this press                                | Two blinks in its color for thinking, 0.84 s (**start**), then dark          |
| `talk`   | It's something to ask the AI. The client starts a conversation for it, see below | Goes on with peach, then green                                               |

- **`number`** is 1 for the first press on a socket, then one more each time. Each number runs once. If the same one comes again on this
  socket, it gets the same answer, and nothing happens twice.
- **Until the answer comes,** the ring turns in peach, as while it connects. The companion answers within 16 s, and after
  20 s (**start**) without an answer, the client shows `failed`.
- **Nothing is ever sent again on another socket, and nothing happens later.** If there's no connection, the client makes one for
  the press. If that takes more than 10 s, or it breaks, it shows `failed`. After a broken connection, it may still have happened.
- `failed` also comes for a press that arrives in the middle of an open conversation. A client doesn't send one then. While an old conversation is still
  retiring, a press is fine.
- A result that the client doesn't know counts as `failed`.
- Somebody who presses once while it waits for an answer wants to talk. The press still runs, and nobody shows its result.

**`talk`.** Only a press opens the microphone, and this was one. So the client does it itself, like after a tap, with the number of the
press. The companion then puts in the prompt that the person has written for it, such as "Help me with dinner. First ask me what's in the fridge.", as if
somebody had just said it. He doesn't read it out. He answers aloud or asks back, hears what people say to it, and goes off as always.

```json
{ "type": "conversation.start", "generation": 2, "press": 1 }
```

It counts once, only for the newest `talk`, and only on the same socket. Otherwise it's `conversation-order`. The start comes after `conversation.retired` of the
conversation that the first press began, like any other.

```text
press                                  peach
→ conversation.start g1, waits
press again after 200 ms
→ conversation.close g1, tap           nobody has heard anything
→ button.pressed 1, twice              still peach
← conversation.ended g1, tap
← conversation.retired g1
← button.answered 1, done              once in its color, then dark
```

### What can be on a press

**A cushion can press, too, and nobody has said a word.** So the companion treats everything on a press like an order by voice without anybody's words
and without a yes:

- It can switch lamps, plugs, fans and TVs, move blinds, start a scene or a script, put something on a list, or ask the AI something.
- Doors, garages, gates, locks, heating, ovens and other machines can't be on a press, and neither can what has to run all the time, such as a freezer, or a
  scene with a door in it.
- The same counts for what the AI does for such a sentence, until somebody says something themselves: no door moves, and it asks before
  everything that it asks for at "Careful".

### Old and new

| Boopler | Companion | What happens                                                                                                                    |
| ------- | --------- | ------------------------------------------------------------------------------------------------------------------------------- |
| old     | new       | It ignores `takesPresses` and `shortcuts`. Every press is a tap. The software's page can't tell                                 |
| new     | old       | No `takesPresses`: it empties its `shortcuts` and sends nothing of this. If somebody has pressed twice before it knew, `failed` |
