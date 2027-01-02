# The computer hears and speaks

ChatGPT Plus, Claude, Mistral and local AI only know text in other people's programs. So for them, the customer's computer does the hearing
and the speaking. This folder has all of it, behind the same `ConversationEngine` as OpenAI's live voice. Tools, light, goodbye and memory
come from the shared core and work as before.

```
microphone → speech detector → pause? → recognizer + "are they done?" → text AI → his voice, sentence by sentence → speaker
```

## What is where

| File                   | What it does                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------ |
| `conversation.ts`      | The conversation: when he asks the AI, when he may speak and act, and what he remembers          |
| `turn.ts`              | How long he waits, which words count while he speaks, and which only want him to be quiet        |
| `pieces.ts`            | Cuts an answer that's still coming into sentences, and says "Strasse" with a long "a"            |
| `numbers.ts`           | Rewrites the numbers that his voice would read wrong, such as "2'997" and "1889"                 |
| `words.ts`             | What the AI is told                                                                              |
| `ears.ts`              | Finds pauses, and asks the recognizer at the right moments                                       |
| `speech-detector.ts`   | Whether there's speech, 31 times a second. Silero VAD 6.3 in plain TypeScript                    |
| `server-recognizer.ts` | The recognizer in llama.cpp's server                                                             |
| `speech-program.ts`    | Talks to `program/`, a small Rust program with his voice and the model that hears if one is done |
| `files.ts`             | Everything that a computer has to download, with its sums                                        |
| `place.ts`             | The short test that finds out where the recognizer runs on somebody's computer                   |
| `rest.ts`              | Lets both programs go when nobody has needed them for a while                                    |
| `check.ts`             | 34 cases with made-up ears, voice and AI, at real speed                                          |

```sh
mise exec -- bun run computer-voice-check                                     # 9 seconds
mise exec -- bun shared/computer-voice/program/build.ts                       # compiles the Rust program
```

## The models

| For               | Model                                                                                                                                                                             | Licence      | Download |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ | -------- |
| Hearing           | [Cohere Transcribe 2 Nano](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano), packed by [syncrea](https://huggingface.co/syncrea/cohere-transcribe-2.0-nano-GGUF)     | Apache-2.0   | 283 MB   |
| Better ears       | [Cohere Transcribe 2](https://huggingface.co/CohereLabs/cohere-transcribe-2.0), packed by [strangelab](https://huggingface.co/strangelab/Cohere-Transcribe-2.0-llama.cpp-GGUF-Q4) | Apache-2.0   | 1.2 GB   |
| Speaking          | [Pokka Mini](https://huggingface.co/bgub/pokka)                                                                                                                                   | Apache-2.0   | 155 MB   |
| Is somebody done? | [Smart Turn 3.2](https://huggingface.co/pipecat-ai/smart-turn-v3)                                                                                                                 | BSD-2-Clause | 32 MB    |
| Is there speech?  | [Silero VAD 6.3](https://github.com/snakers4/silero-vad)                                                                                                                          | MIT          | 1.2 MB   |

Together with llama.cpp's server that's 490 MB on a Mac and 505 MB on Linux, without the better ears. No Python, and no GPL.
Both programs end by themselves as soon as nobody holds the other end of their input any more.

**On Linux, the Rust program brings everything along that it needs** (it's built with musl). Built the usual way, it only starts on a system
that's as new as the one that compiled it: a rolling-release Linux build wanted glibc 2.44, and even Ubuntu 26.04 only has 2.43. llama.cpp's
server needs glibc 2.34 and the libstdc++ of GCC 12, so it runs from Ubuntu 22.04 and Debian 12 on. On a Mac, it runs from macOS 13.3 on.

**The product site promises these systems.** So look again when llama.cpp gets a new version:
`objdump -T` names the glibc that a file wants, and `otool -l` the macOS (`minos`).

Two people whom we don't know have packed the ears smaller. So we've compared every table in there with Cohere's own files (29 December 2026): it's
exactly theirs, only rounded to 4 bits. With 8 bits, both hear just as well, but the small ones need half as much room again, and the better ones
nearly twice as much. On a PC, 4 bits are 20 to 30 % faster. On a Mac's processor they're 40 % slower, but nobody notices these 0.05 seconds.

**He has three voices: "Jonas", "Lea" and "Vera".** They lie in the Rust program, in `program/voices`, and people pick one on the page. Until
then, he has the first one. They're synthetic speech designed from a text description with
[Qwen3-TTS-12Hz-1.7B-VoiceDesign](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign) (Apache-2.0) and encoded for Pokka with
`encode_voice`, so he sounds the same on every computer and in both languages. No recording was used to design these voices.

- **A voice of your own,** without rebuilding: set `"voice"` in `settings.json` to a `.safetensors` file (relative to the profile folder or
  absolute), or `BOOPLER_VOICE` in the environment. It's on the page under the name of its file, and he has it until somebody picks another one.
- **To repair one,** replace its file and build the program again. **To add one or take one away,** or to put another one first, change `voices` in
  `boopler/app/state.ts`, its words in `boopler/app/locales/`, `VOICES` in `program/src/main.rs`, and the lists in `THIRD_PARTY_NOTICES.md` and
  `scripts/check-leaks.ts`. `bun run voices-check` finds what's missing. Whoever had one that's gone gets the first one.

## How fast it is

From somebody's last sound to his first one, with real ears and his real voice. The text AI is a stand-in with the times of a fast one: 0.28 s
to the first word, then 15 ms for each. The gateway and the Wi-Fi come on top. Measured on 29 December 2026 on a Linux laptop (AMD Ryzen AI 9
HX 370, Radeon 890M), while hardly anything else ran on it.

| Where the recognizer runs | Ryzen AI 9 laptop      | The same with better ears | Apple M4 Mac           |
| ------------------------- | ---------------------- | ------------------------- | ---------------------- |
| Graphics chip             | **0.79 s** (0.61-1.12) | **0.83 s** (0.70-1.13)    | **0.78 s** (0.61-1.12) |
| Processor, four threads   | **0.76 s** (0.60-0.81) | 0.97 s (0.77-0.98)        | **0.78 s** (0.64-1.12) |

That's the median of six or eight sentences each, and the range. While 20 other programs work on the laptop, it's 0.9 to 1.0 s. On the Mac, it's the same
with the first question after a long break (0.76 and 0.78 s, six sentences each).

- **Through the whole program,** with the gateway and a made-up AI that needs 0.5 s for its first word, it's 1.1 to 1.3 s (four questions, at a
  load of about 13).
- **With a real AI** (`gpt-6-luna` from OpenAI, ten questions in a made-up home, five times), everything that he did was right. On the quiet laptop,
  his first sound came after 0.8 to 1.2 s when he was sure that somebody is done, and after 1.5 s when he wasn't. With tools, it took 1.9 to 2.8 s,
  because every tool is one more request of about half a second. At a load of 15 to 25, everything took up to twice as long. Ten questions cost
  less than 0.2 cents.
- **With everything on one computer:** with his own local AI (Gemma 4 26B) on the Ryzen AI 9 laptop, it's 1.13 to 1.18 s through the whole program, at a load
  of 3.5. Nothing leaves the computer then. In the made-up home, ten of ten questions came out right. With tools, that took 5.5 to 9.6 s, at a load of
  10 to 20.
- **Where the time goes:** 0.22 s until it counts as a pause, 0.1 s for the recognizer, 0.28 s for the AI's first word, 0.1 s for the rest of
  its first sentence, and 0.12 s for his voice.
- **He asks the AI in every pause,** also when nobody knows yet whether they're done. Before that's sure, nobody hears the answer, and no
  tool runs. With `asksEarly: false`, he waits, and is about 0.4 s slower. That's for an AI where every question costs something.
- **He waits at least 0.8 s,** because his answer is hardly ever there any sooner. In doubt it's up to 1.5 s, and 2.5 s if somebody clearly stopped
  in the middle. "Whether somebody is done" below has the numbers.
- **Tried, and no use:** asking the AI whether a question is over. Of 48 whole questions, the sound alone left him in doubt with 5, and the AI's answer
  would have helped with 2 of them. Of the same questions cut in the middle, it would have made him speak too early with 3. It answers "Wie viel
  sind 27?" with "27." And letting it want several tools at once changed nothing, because it still asks for one after the other.
- **When somebody interrupts him, he's silent after 0.43 s** (0.39 to 0.64, six times), and with the better ears after 0.50 s (0.42 to 0.63).
- **"Stopp!" asks no AI.** If somebody only says "Stopp" or "Sei still" while he talks or is about to, he's silent, and the AI learns about it
  with the next question. Before, our own small one answered "Ich verstehe nicht, was du mit Stopp meinst" (three of three times), and once it tried
  to switch off the light. "Moment" and "Warte" do the same, also while he's silent. But if he has just changed something, or isn't talking, "Stopp!"
  can mean the music or the blinds. Then the AI decides.
- **From the end of a question until the end of his answer, he looks at new words every 0.32 s,** also while the AI still thinks. So he notices that
  somebody goes on, and doesn't begin to speak then.
- **The conversation doesn't end while somebody talks.** After a quiet time, it ends by itself. So once five seconds have gone by without a word, he
  looks 1.2 s after somebody has begun whether these are words, and then every five seconds.
- **An AI on this computer reads his instructions ahead of time,** at the start and after every conversation. Once somebody has connected a
  service or told him something new about himself, call `prepare()` on the engine.

## On somebody's computer

**Nobody has to pick a model.** With one button, he gets the small ears and tries the computer. `tryOut` (`place.ts`) finds out where the recognizer
runs: he says a sentence that nobody hears, and it writes that down, on the processor and on the graphics chip. What counts is how long
somebody would wait after their first question. The graphics chip has to be clearly faster, start in time, and write the right words. If a
computer is too weak for either of them, the test says so.

### Better ears for a strong computer

If he'd still answer within 1.6 seconds with them, and the computer has 16 GB of memory, he offers better ears with a second button. That's after
the first test, so he knows this computer and doesn't have to guess. Once they're there, he tries them out as well. If they're too slow after all, he
keeps the small ones and gives the room back.

| Sentences in which he gets something wrong, of 100                             | Small ears   | Better ears  |
| ------------------------------------------------------------------------------ | ------------ | ------------ |
| German: close, from across the room, while others talk                         | 5, 14, 32    | 6, 7, 13     |
| English: close, from across the room, while others talk                        | 8, 8, 23     | 6, 6, 15     |
| Real Swiss German, wrong words, [measured by syncrea][swiss-log]               | 34.5 %       | 24.5 %       |
| **How long one sentence takes:** Ryzen AI 9 laptop, graphics chip or processor | 0.06, 0.13 s | 0.13, 0.30 s |
| Apple M4 Mac, graphics chip or processor                                       | 0.07, 0.15 s | 0.17, 0.52 s |
| **Until his first sound** on the Ryzen AI 9 laptop, graphics chip or processor | 0.79, 0.76 s | 0.83, 0.97 s |
| The same on the Apple M4 Mac, as the test itself says                          | 0.84 s       | 0.86 s       |
| Silent after somebody interrupts him, on the Ryzen AI 9 laptop                 | 0.43 s       | 0.50 s       |
| Memory while somebody talks                                                    | 0.5 GB       | 1.4 GB       |

All from 29 December 2026, on the quiet laptop. The sentences are 160 wishes, each from two of five made-up voices, and others talk 8 dB quieter. That's
how he understood "Stell den Bäcker auf halb sieben" and "ein Zug nach Chor" with the small ones. On a laptop from 2020 (Ryzen 7 4750U), we expect
an answer after about 1.1 seconds with the better ones. That's calculated from [what others have measured](https://github.com/handy-computer/transcribe.cpp).

[swiss-log]: https://github.com/syncrea/swiss-german-transcribe/blob/main/docs/log.md

**An idea for later: Swiss German on a weak computer.** There's a [special version](https://huggingface.co/syncrea/swiss-german-transcribe-GGUF) of the
small ears that gets 22.6 % of the words wrong instead of 34.1 %. But it gets worse at German and English, so he'd have to ask once whether people
speak Swiss German with him. Deferred for now (29 December 2026).

### Where the recognizer runs

**When nobody talks to him, he takes no memory** (`rest.ts`). Both programs go five minutes after somebody has needed them for the last time, and
start again at the next press, while people talk. On a computer with 32 GB or more they stay, because nobody misses that memory. Once a
minute, he looks whether the computer is short of memory. Then they go, too, however large it is.

That's why most computers end up with the processor: a graphics chip is faster, but some take too long to start. Measured on the Ryzen AI 9 laptop on 29
December 2026, once while hardly anything ran on it, and once with a load of about 20 from builds and tests at 90 °C:

|                             | Processor, four threads | Graphics chip                              |
| --------------------------- | ----------------------- | ------------------------------------------ |
| One short sentence          | 0.14 to 0.24 s          | 0.05 to 0.12 s                             |
| The same on the busy laptop | 0.8 to 1.5 s            | 0.1 to 0.6 s                               |
| Starts again in             | 0.3 s                   | 1.3 to 2.4 s                               |
| The same on the busy laptop | 1 to 1.5 s              | 7 to 10 s, and 4 s for the first sentence  |
| Memory                      | 0.46 GB                 | 0.15 GB, and 0.7 GB of the graphics chip's |

- **On the Apple M4 Mac,** a sentence takes 0.15 s on the processor and 0.07 s on the graphics chip. Both start in 0.2 to 0.3 s, and both take 0.5 GB,
  because a Mac shares its memory. The test picks the processor there, and takes 2 to 3 s. A MacBook Air with an M1 is a bit more than half as
  fast, so we expect about 0.9 s until his first sound. That's calculated, not measured.
- **Until his first sound on the busy laptop:** 1.5 to 2.0 s with the processor, and 1.3 s with the graphics chip if it's loaded already. So
  that's what the test picks there.
- **Four threads are enough.** With one it's 0.97 s for a sentence, with two 0.47, with three 0.31, with four 0.24, with six 0.19, and with
  twelve 0.14.
- **Without AVX-512,** as on most laptops until today, hearing takes 0.38 s instead of 0.24, and his voice starts after 0.09 s. That's on the same
  laptop, only without these instructions. A laptop from 2020 is about half as fast on top of that, so we expect an answer after about 1.4 s
  there. That's calculated, not measured.
- **His voice** always runs on the processor and takes 0.28 GB. With four threads it starts after 0.06 to 0.11 s.
- **While somebody asks something, the recognizer does nothing until they pause.** Before, it wrote down their words every 1.2 s, and a slow
  computer was still busy with that when they were done. Tried on the efficiency cores of an Apple M4, twelve questions each, before and after in turns:
  with four threads he has the words after 0.63 s instead of 0.70, and the slowest after 0.9 s instead of 3.4. With two threads it's 1.05 s instead
  of 1.14, and 1.4 s instead of 1.9. A fast computer is as fast as before, and has less to do.
- **Starting the recognizer after 0.1 s of silence instead of 0.22 s** would save a tenth of a second on the processor. But 3 to 7 of 48
  sentences came out differently then, so he doesn't.

## While others talk

He takes the one who asks as the measure. Whatever is 15 dB quieter comes from somebody else, from a TV or from a radio (`othersBelowDb` in
`ears.ts`). So their talk doesn't keep him from noticing that a question is over, and it doesn't get into it. Once he has answered, anybody can
ask.

Measured on 29 December 2026 with 24 questions close to him, and with other people's sentences behind them without a break. All of it comes from
made-up voices. In brackets is the speech detector alone, as it was before:

| Others are quieter by | Notices the end of a question after | The slowest tenth | In the next 6 s, takes them for somebody who goes on |
| --------------------- | ----------------------------------- | ----------------- | ---------------------------------------------------- |
| Nobody else talks     | **0.20 s** (0.29)                   | 0.22 s (0.34)     | never (never)                                        |
| 25 dB                 | **0.20 s** (0.99)                   | 0.22 s (2.28)     | never (2.1 times)                                    |
| 20 dB                 | **0.20 s** (1.22)                   | 0.22 s (2.35)     | 0.1 times (2.0)                                      |
| 15 dB                 | **0.21 s** (1.26)                   | 0.44 s (2.35)     | 1.8 times (2.0)                                      |

**What the AI gets then,** with the real recognizer, 48 questions for each line:

| Others are quieter by | Words that are wrong: German, English | He takes the question after | The slowest tenth |
| --------------------- | ------------------------------------- | --------------------------- | ----------------- |
| Nobody else talks     | 2.9, 1.7 % (2.9, 2.2)                 | **0.78 s** (0.87)           | 1.39 s (1.22)     |
| 20 dB                 | **2.3, 2.2 %** (14.6, 20.2)           | **0.79 s** (1.60)           | 1.50 s (3.49)     |
| 15 dB                 | **5.8, 4.5 %** (17.5, 14.6)           | **0.94 s** (1.73)           | 2.09 s (3.49)     |

- **Nobody's own words get lost.** Not in one of the 24 sentences did somebody's voice go on after he had stopped listening, also not from four
  meters away, and not when something fell down in the middle, 15 dB louder than the voice.
- **Others who are nearly as loud as the one who asks** still get in. The AI has to tell then.

## Numbers

AIs write numbers as digits, because then they calculate better. His voice makes words out of digits by itself, but it doesn't know Swiss prices,
German years and ordinals, and a few more. `numbers.ts` turns those into something that it knows. The transcript keeps what the AI wrote.

The rules come from real answers. On 29 December 2026, three AIs answered 42 everyday questions in both languages, about times, prices, dates, the
weather, recipes, phone numbers, sums and more: `gpt-6-luna` from OpenAI (twice), and our own local ones, Gemma 4 26B and E4B. What they looked up
was written the way Swiss, German and Austrian pages do it. Of the answers with a number, 55 of 146 in German and 24 of 142 in English had
something in them that he would have said wrong:

| The AI writes                             | Without `numbers.ts`, he says         | Of 168 answers |
| ----------------------------------------- | ------------------------------------- | -------------- |
| 2'997, 3.913.644                          | "zwei neunhundertsiebenundneunzig"    | 15             |
| 1889                                      | "eintausendachthundertneunundachtzig" | 10             |
| 129,90 Euro, CHF 4.50, 4,99 €/Monat       | "vier Komma neun neun Euro"           | 8              |
| etwa 1 Stunde                             | "etwa eins Stunde"                    | 7              |
| der 16. Präsident, vom 6. bis 14. Februar | "der sechzehn Präsident"              | 7              |
| 21.5 Grad                                 | the voice gets no "Komma" and guesses | 4              |
| 20.05 Uhr                                 | "zwanzig fünf Uhr"                    | 3              |
| 42 g, 6 dl                                | the letters                           | 3              |
| 9 Uhr 00                                  | "neun Uhr null null"                  | 2              |
| English: CHF 4.50, 2.50 francs, 4.99€     | "C H F four point five zero"          | 13             |
| English: 31 March                         | "thirty-one March"                    | 6              |
| English: February 6 to 14                 | "February sixth to fourteen"          | 2              |

**What comes up in fewer than about 1 of 80 answers has to wait,** so that the rules stay few. We saw "1½", "plus 41 44 000 00 00", "Fr. 2.50" and
"-3,5 degrees" once each. "Die 2. Halbzeit" is still "die zwei. Halbzeit", because "die 3." can also mean number three, and "am 3. und 4. Januar" is
"am dritten und vierter Januar". No AI wrote any of these two.

**A wrong number is worse than a clumsy one.** So the rule for money reads the whole amount, in every way that pages write it, or it changes
nothing. And in German, a number with a point can also be a time, a date or a version: "8.17", "28.12." or "26.2". It only gets its "Komma" if a unit,
a sum or its look proves that it's a decimal, as in "2.50 Prozent". If you change a rule, print what he says for a lot of real text, and read it.
That's how we found that "1,789 Euro" for a litre of petrol had become 1789 Euro.

## Why these

**Hearing.** 48 sentences that people could say to a Boopler, half of them German, each from two made-up voices: close by, from far away in a room, and with other people talking. Words that were wrong:

| Model                                        | German: close, far, others talk | English: close, far, others talk | Real people, German | Size   | Licence     |
| -------------------------------------------- | ------------------------------- | -------------------------------- | ------------------- | ------ | ----------- |
| **Cohere Transcribe 2 Nano**, his small ears | 3.3, 3.6, 10.7 %                | 0.3, 0.3, 3.7 %                  | 4.4 %               | 283 MB | Apache-2.0  |
| **Cohere Transcribe 2**, his better ears     | 1.5, 1.8, 5.1 %                 | 0.3, 0.3, 1.4 %                  | 3.3 %               | 1.2 GB | Apache-2.0  |
| Its version for Swiss German                 | 4.8, 7.8, 19.4 %                | 0.3, 0.6, 5.3 %                  | 6.1 %               | 283 MB | Apache-2.0  |
| GigaAM Multilingual v2                       | 2.4, 1.8, 5.1 %                 | 0.0, 0.3, 3.1 %                  | 3.9 %               | 868 MB | MIT         |
| Parakeet TDT 0.6B v3                         | 0.9, 5.4, 24.2 %                | 1.7, 2.2, 9.6 %                  | 5.2 %               | 916 MB | CC-BY-4.0   |
| Apple's own, only on a Mac                   | 3.3, 4.5 %                      | 2.2, 5.1 %                       | 6.8 %               | –      | –           |
| Nemotron 3.5 (ours until now)                | 12.5, 16.4, 45.7 %              | 4.2, 5.9, 39.3 %                 | 10.3 %              | 931 MB | OpenMDW-1.1 |
| TranscribePsy2 250M                          | 1.8, 5.3, 37.4 %                | 2.2, 2.8, 22.5 %                 | –                   | 305 MB | Apache-2.0  |

- "Real people" is FLEURS, sentences that people read aloud, [measured by others](https://gist.github.com/pskraemer11/ac1d514a4d32db55db978e53a426742c).
  The one for Swiss German is from its own page. With so few sentences, a difference of two points means nothing here.
- **A smaller model for weak computers** is no use. TranscribePsy2 is faster, but it writes down everybody who talks.
- **Apple's own recognizer,** part of macOS since version 26, is about as good and as fast as ours, so it could save Mac owners the download one
  day.
- **GigaAM hears better when others talk,** but it comes from Russia's Sberbank, which is under sanctions. And it doesn't run in llama.cpp.
- **What people already have,** such as Speaches or Kokoro: Kokoro has no German voice, and Whisper takes 1.1 s for a sentence on an M4, where the
  better ears take 0.2 s. It also makes more mistakes. So he doesn't look for them.
- **Swiss German:** the special version gets [22.6 instead of 34.1 %](https://huggingface.co/syncrea/swiss-german-transcribe) of the words wrong,
  according to its makers. We haven't tried that ourselves.

**Speaking.** Pokka Mini starts after 0.12 s and needs no graphics card. With the voice "Vera", 127 of the 128 sentences of our test came
out right (one slurred German ordinal, "neunundzwanzigste"), and short answers such as "Ja.", "Nein.", "Yes." and "No." came out cleanly.

**Whether somebody is done.** Two things tell him. The recognizer writes a mark after every whole sentence, so without one, somebody goes on. With one,
Smart Turn decides, which listens to how it sounds. We tried that on 29 December 2026 with 160 wishes from five made-up voices, 560 recordings, and with
the same ones cut in the middle:

| How it ends              | Of all whole wishes | Of all that were cut | He waits |
| ------------------------ | ------------------- | -------------------- | -------- |
| No mark                  | 0 %                 | 27.5 %               | 2.5 s    |
| A mark, sound below 0.25 | 3.8 %               | 33.6 %               | 1.5 s    |
| From 0.25                | 5.7 %               | 11.4 %               | 1.15 s   |
| From 0.7                 | 6.8 %               | 8.4 %                | 0.95 s   |
| From 0.9                 | 83.8 %              | 19.1 %               | 0.8 s    |

The mark also comes from far away and while others talk: at most 2 of 95 had none. Most of the cut ones in the last line are whole wishes by themselves,
such as "Mach das Licht aus". Before, there was also a list of words after which
nobody is done. "Ein" and "das" were on it, so he waited for 2 s after "Schalt das Licht ein." and "Was ist das?". Without it, only half as many whole
wishes wait for more than 1.2 s (3.8 instead of 7.7 %), and he breaks into a pause as rarely as before.

## What we don't know yet

- **Others who are about as loud as the one who asks:** he hears them, too. The AI is told to answer `[quiet]` then. How often it does that isn't
  measured.
- **His own voice in the microphone:** with an echo of -20 dB, he noticed all six interruptions, after about 0.7 s. With -10 dB, five of
  six, after about 0.8 s. He never interrupted himself. Acoustic echo cancellation on the physical hardware is handled on the firmware side.
- **A Swiss accent and dialect** with real people.
- **Other people while he looks something up:** new words stop the search, because they can be meant for him, such as "no, I meant Bern". If they
  weren't, nobody gets an answer to the first question.
