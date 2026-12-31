# The sound that proves which computer he's talking to

Somebody adds a new Boopler over Bluetooth. Before he gets the Wi-Fi password, both sides have to know that nobody nearby has pushed in. The
computer plays a little voice for that, for a fifth of a second, and he checks a faint sparkle in it.

**State:** the chip's code compiles for the ESP32-C3, but has never run on one. The sound was only tried in a simulation. Only automatic reviews have
looked at the agreement on the encryption so far, so don't ship it before somebody has who knows encryption.

## How it works

```text
Boopler                                        computer
                                               ← one byte
→ promise = SHA-256("boopler promise", his key, his nonce)
                                               ← its key, its nonce
→ his key, his nonce                           checks the promise

both: secret      = X25519(own key, other key)
      session     = SHA-256("boopler session", secret, his key, his nonce, its key, its nonce)
      fingerprint = SHA-256("boopler fingerprint", his key, his nonce, its key, its nonce)

                                               ← an empty message: "have you heard it?"
→ not yet, and how loud it is around him       plays one of the 64 versions of this fingerprint
hears one of them: trusts this session, and only this one
lights up as many quarters of his ring as the fingerprint says,
and goes on listening until he has his home
                                               ← an empty message: "have you heard it?"
→ which version it was                         is it the one that was played?
                                               asks which picture looks like him
                                               the right click: trusts this session, too
                                               ← the Wi-Fi, his home, his settings
```

**The sound is the proof, for both sides.**

- **He knows the computer by it.** If somebody is in the middle, the computer plays the sound of another session. By chance he takes one of those for his own
  at most once in 9 million times.
- **The computer knows him by it, too.** The same fingerprint has 64 versions of the sound. The computer picks one at random, tells nobody, and he has to say
  which one it was. Whoever isn't in the room can only guess.

**The picture passes on that he has heard his own,** and it's there for somebody who can hear into the room. Without the right sound he stays dark, so whoever
looks at him can't click on any of the four. That a yes from a person is enough in this direction is known from [Saxena, Ekberg, Kostiainen and Asokan][paper],
where one device checks a light and a person passes its yes on. There are four pictures because people would click a plain yes without looking. So nothing else
that he ever shows may look like one of the four.

- **The fingerprint is no secret.** It only fits these two keys. Somebody in the middle has two sessions with two different fingerprints.
- **The promise is what makes that safe.** Without it, somebody in the middle changes a nonce until the other fingerprint is close enough.
  One core of a laptop needs about 8 seconds for that. With the promise, there's one try for each session.
- **Nobody can try it in silence.** Somebody in the middle knows both fingerprints before the sound comes, and could leave and come back until they're close
  enough. So one press is good for three agreements (`boop_pressed`), and one click on "Add a Boopler" for three offers (`startRound`). That leaves five
  chances with three sounds each. All of them together succeed at most once in 600,000 times.
- **What he hears belongs to one session.** Every session has a number, and `boop_trust` takes it. If his ear or a finger is a little slow, it can't open the
  next session.
- **Every message** is encrypted with AES-256-GCM, with a number and a direction instead of a random nonce.
- **An empty message is the question about the sound,** and nothing else ever sends one. A Boopler without a computer asks for the next piece with one byte, a `0`
  (`shared/alone/`). So the two can't be mixed up, whenever they come.
- **Both sides have a lock.** Until he has heard the sound, only an empty message gets through to him, and one that says "count from now on" (`security.c`). Until he has named the right version
  and somebody has clicked on the right picture, the computer sends nothing else (`answered` and `confirm` in `pair.ts`). So nobody has to remember to
  refuse anything.
- **The sound** is called "Little voice". People hear a voice that goes up from 392 to 494 Hz. At its start and right after it there's a
  sparkle of 8 tones between 3 and 7 kHz, and each of them sits in one of 16 places. So the two sparkles carry 64 bits, from the first 8 bytes of the
  fingerprint. Each version moves all tones, and two versions share one of them at most.
- **He doesn't decide tone by tone.** Each one gives him evidence, from 3 bits against to 4 bits for it. With 31 bits together, it's his.
- **He says how loud it is around him** before the computer plays. In a quiet room the sparkle is so faint that people hardly hear it. While they talk, it's up
  to 12 dB stronger, and the voice speaks up, too. If he hasn't heard the sound, it comes twice more, 7 dB stronger each time (`sparkleFor` in `sound.ts`).
  A forged byte only makes it louder or fainter.

| What somebody tries                                    | What happens                                                                                                                                                                                                                                                              |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pretends to be a new Boopler                           | They'd have to hear the sound to name its version. A wrong one ends the round, and it takes a new click on "Add a Boopler". And the real one stays dark, so nobody can click on the right picture. With "None of them", the computer goes on to the next one that's awake |
| Plays a sound of their own, to take him                | He hears the computer's, too. A strange sound ends the session, before his own or after it, and then he talks to nobody until somebody presses him again (`boop_doubt`)                                                                                                   |
| Drops the session until two fingerprints are close     | After three he needs a new press, and the computer a new click                                                                                                                                                                                                            |
| Sends him something before he has heard the sound      | The session ends                                                                                                                                                                                                                                                          |
| Wants the Wi-Fi from the computer before the click     | It sends nothing                                                                                                                                                                                                                                                          |
| Changes a message, repeats one, or sends it back       | The session ends                                                                                                                                                                                                                                                          |
| Sends a message from an earlier session                | It doesn't fit, and the session ends                                                                                                                                                                                                                                      |
| Shows another key than the one that was promised       | The computer stops                                                                                                                                                                                                                                                        |
| Sends a key with which everybody would know the secret | He stops                                                                                                                                                                                                                                                                  |
| Gives the same answer twice                            | The computer refuses the second one, because it would use the same numbers again                                                                                                                                                                                          |
| Stops halfway                                          | The next connection begins anew. After 3 minutes he sleeps                                                                                                                                                                                                                |

**Without a loudspeaker,** or if he doesn't hear the computer, he shows five pictures on his ring, one after the other, again and again. The page shows all eight
pictures that there are, and people click on what they see on him (`confirmRow` in `pair.ts`). Only if all five are right, it says how often to press him now,
from 3 to 6 times.

- **The pictures** differ in how much of the ring is lit: a quarter, a half, three quarters, or all of it. So it doesn't matter how somebody holds him. And they
  come in white or in blue, which people see who mix up red and green, too.
- **Nobody passes without looking.** If somebody is in the middle, he shows the pictures of another session, and they fit once in 32,768 times. With all five
  chances, that's once in about 6,600 times.
- **He only counts once the computer has told him to.** It sends that together with the number for the page (`confirmRow`). So a press from before never counts, also if it
  was the right number by chance, and there's no report about it that could come late.
- **The number tells him that the pictures were right.** That message alone proves nothing, because somebody in the middle could send it, too. But only the right page
  says the number, and only after the pictures. It comes from the fingerprint, so he knows it as well (`press.c`).
- **Once or twice is impatience** and changes nothing. After another number for the third time, he ends the session. Telling him again to count doesn't give anybody more
  tries.
- **It's more work than the sound,** so the page only takes this way if it has to.

**The page must not say what he shows.** It shows all four pictures and asks. A sentence such as "He's green now" would be right for a stranger, too. And a
click only counts for the session that the page has asked about.

**His answer** to the ear is two notes upwards: 587 Hz for 170 ms, then 880 Hz for 260 ms, with 40 ms of soft edges. It's the sound that he has for a failure,
turned around, and it begins with the note of his warning. So all three have the same voice.

## Files

| File                                               | What it does                                                                                                                                  |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| [`chip/boop.c`](chip/boop.c)                       | Listens. 2.2 KB of program, 3.3 KB of memory while it runs, whole numbers only. About a fifth of the processor, by the number of instructions |
| [`chip/pair.c`](chip/pair.c)                       | His half of the agreement, with mbedTLS                                                                                                       |
| [`chip/security.c`](chip/security.c)               | Plugs it into Espressif's `protocomm`, beside its security 1 and 2                                                                            |
| [`chip/press.c`](chip/press.c)                     | Counts how often he's pressed after his pictures                                                                                              |
| [`pair.ts`](pair.ts)                               | The computer's half                                                                                                                           |
| [`him.ts`](him.ts), [`ear.ts`](ear.ts)             | His half and his ear once more, for the practice in the phone's app and for a computer that plays him                                         |
| [`crypto.ts`](crypto.ts)                           | The encryption for both. It only calls what phones, browsers and Bun have built in (Web Crypto), so nothing in there is ours                  |
| [`sound.ts`](sound.ts)                             | Makes the sound. It imports nothing, so a page can use it                                                                                     |
| [`ring.ts`](ring.ts), [`chip/ring.c`](chip/ring.c) | What he shows on his ring, for the page and for him                                                                                           |
| [`try/`](try)                                      | Tries all of it without a chip                                                                                                                |

## Try it

```sh
try/build.sh                      # the chip's code for this computer, with the encryption library of ESP-IDF (podman or docker)
mise exec -- bun try/chip.ts      # both halves talk to each other, also with forged, repeated and swapped messages (a minute)
try/rooms.py --voices <folder>    # made-up rooms, people who talk, and somebody who listens from outside (uv, bun, and WAV files with 16 kHz)
```

The voices should come from speech programs. Nobody has to be recorded for this.

## What came out on 28 December 2026

200 tries for each room, laptop at 52 dB if nothing else is said:

| Room                                           | The first time | By the third time | Notices a sound that isn't his |
| ---------------------------------------------- | -------------- | ----------------- | ------------------------------ |
| Living room, 2 m and 4 m                       | 100 %          | 100 %             | 100 %                          |
| Tiled bathroom, 2 m                            | 100 %          | 100 %             | 100 %                          |
| Very quiet laptop (42 dB), 2 m                 | 100 %          | 100 %             | 100 %                          |
| Living room, 2 m, somebody talks 1 m from him  | 100 %          | 100 %             | 94 %                           |
| Tiled bathroom, 2 m, somebody talks            | 99.5 %         | 100 %             | 94 %                           |
| Some tones 20 dB weaker, laptop 45 dB, 1 m     | 98 %           | 100 %             | 95 %                           |
| Very quiet laptop (42 dB), 1 m, somebody talks | 80 %           | 100 %             | 61 %                           |
| Two people shout, quiet laptop (50 dB), 2 m    | 61 %           | 100 %             | 33 %                           |

- **He never named the wrong version,** and he never took the echo of his own for a strange sound (0 of 1,800 each).
- **A sound for somebody else** passes at most once in 9 million times. That counts every moment and all 64 versions together, and it's calculated, not tried
  out. Three seconds of people talking loudly pass at most once in 5 million times.
- **In one hour of people talking loudly** next to him, he heard a strange sound in it 11 times, and never his own. In a
  quiet room it's about once in two hours. Then somebody has to press him again.

**Can somebody outside find out which version it was?** With a very good microphone, and if they know what to look for:

| Where                         | In a quiet room | While people talk in there, because the sparkle is stronger then |
| ----------------------------- | --------------- | ---------------------------------------------------------------- |
| Next room, door closed        | 98 %            | 100 %                                                            |
| Outside at 5 m, window open   | 100 %           | 100 %                                                            |
| Outside at 5 m, window closed | 0 %             | 94 %                                                             |
| Next apartment, thin wall     | 0 %             | 37 %                                                             |
| Next apartment, normal wall   | 0 %             | 0 %                                                              |

So the version keeps out strangers who can't hear into the room. For the others there's the picture on his ring. And the sound must never be a password.

## What it doesn't stop

**Somebody who drowns the computer out.** They'd have to be in the middle, and play a sound of their own at the same moment that's a bit louder where he lies.
Then he only hears that one. For half a second after a sound of his own he hears nothing else either, because of the echo. That takes a loudspeaker in the
room or at an open window, at the very moment when somebody adds a new one. Then they can take him, and they get the Wi-Fi password, too.
A device-signing key of his own stops the second half: nobody gives him anything over Bluetooth before he has signed the fingerprint
with it. That check isn't in this folder yet. Whoever builds a way over Bluetooth, for the phone or for a computer, has to add it before the first series.

## What isn't proven

Everything above comes from calculations and a simulation. Nobody has tried it with

- **real microphones,** in their housing, or with a hand that covers them,
- **a real laptop or phone** and its loudspeaker,
- **an iPhone whose mute switch is on.** It may silence a page in Safari. An app can avoid that,
- **the real chip.** The agreement takes one new key and one X25519, but nobody knows yet how long that is.

His microphone needs enough room: in the simulation, 90 dB is the loudest sound that he can take. And he should begin to listen a moment after the press,
because his own button makes noise.

[paper]: https://eprint.iacr.org/2006/050
