# AIs that only know text

ChatGPT Plus, Claude, Mistral and local AI have no voice that other programs may use. So the customer's computer hears and speaks, and one of these does
the thinking. Whoever hears and speaks sees all of them through one small interface, [`text-ai.ts`](text-ai.ts), and doesn't know which one it is.

**Which way leads to which plan, and whether its maker allows it: [WAYS.md](WAYS.md).**

| File                  | What it does                                                                                                     |
| --------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `text-ai.ts`          | The interface: instructions, what was said before, tools, an answer in pieces, and a stop at once                |
| `ask-once.ts`         | What all of them have in common: the tools, stopping, and one of our words for everything that can go wrong      |
| `openai.ts`           | OpenAI with a key or with a ChatGPT plan                                                                         |
| `chatgpt.ts`          | OpenAI's official "Sign in with ChatGPT"                                                                         |
| `claude.ts`           | Claude, with Anthropic's own package                                                                             |
| `chat-completions.ts` | OpenAI's older format, which Mistral, OpenRouter, LM Studio, llama.cpp and many others understand                |
| `without-thinking.ts` | Switches off the silent thinking of a model at home, because each program has its own way to do that             |
| `ollama.ts`           | Ollama in its own format, because only that one can give a model more than 4,096 tokens                          |
| `lm-studio.ts`        | LM Studio, which has to load a model with enough room first                                                      |
| `openrouter.ts`       | OpenRouter's sign-in, for hundreds of AIs with one account                                                       |
| `search.ts`           | Searching the web with a ChatGPT plan, with Claude or with any AI at OpenRouter                                  |
| `reminder.ts`         | One to three sentences before each question, for every AI at home and for all that we don't know                 |
| `try-out.ts`          | A small test with made-up tools, for an AI that we don't know                                                    |
| `room.ts`             | Shortens long results, so that a local AI still has room for the next question                                   |
| `local/find.ts`       | Finds every AI program that runs on this computer                                                                |
| `local/listening.ts`  | Which ports are open on this computer, and which program is behind one                                           |
| `local/files.ts`      | Finds the models that somebody has downloaded already                                                            |
| `local/gguf.ts`       | What the beginning of such a file says about its model                                                           |
| `local/here.ts`       | All of that in one list, and the one that he suggests                                                            |
| `local/found.ts`      | Talks to a program that somebody already has                                                                     |
| `local/own.ts`        | Runs a model with llama.cpp's server from [`models/`](../models/README.md): our own one, or somebody else's file |
| `local/own-models.ts` | Which models he brings himself, for how much memory                                                              |
| `local/signs.ts`      | How each family of models begins a tool                                                                          |
| `local/speed.ts`      | Whether a model should be fast on this computer                                                                  |
| `local/made-up.ts`    | A made-up computer to try all of this                                                                            |
| `stand-in.ts`         | Made-up AIs in all of these formats, and made-up sign-ins                                                        |

## How it works

- **An AI only has to answer one request** (`AskOnce`). It gives its words as they come, and at the end the tools that it wants. `createTextAi` does the rest.
- **Whoever asks sends everything each time.** Nothing stays at the provider. What an AI wants back exactly as it was, such as hidden thoughts around a call,
  its own file keeps for a while.
- **No long thinking.** A person waits for the first word. With OpenAI's small model it comes after half a second. Claude's larger models can't switch it off,
  so they think as little as possible.
- **A model at home may not think silently either,** see [`without-thinking.ts`](without-thinking.ts). He tries one way after the other to switch that off, and keeps
  the one that works. On 29 December 2026, Qwen 3.5 with 4 billion numbers did this on a Ryzen AI 9 laptop. "Never" means that it still thought after 100 tokens:

  | First word after              | Nothing sent | `enable_thinking: false` | `reasoning_effort: "none"` |
  | ----------------------------- | ------------ | ------------------------ | -------------------------- |
  | llama.cpp (vLLM, SGLang, MLX) | never        | 0.2 s                    | not tried                  |
  | KoboldCpp                     | never        | 0.4 s                    | 0.9 s                      |
  | LM Studio                     | never        | never                    | 0.1 s                      |

  Gemma 4 also thinks in LM Studio if nothing is sent, and doesn't with the last one. The three in brackets have the first field in their source code, but nobody
  has tried them. Ollama has a switch of its own, and our own server never thinks.

- **A stop is a stop.** The connection closes, so the provider and the graphics card stop, too, and the same question can come again with more words. A tool that
  works right now gets the same signal, so nothing changes in the home that nobody wants any more.
- **What goes to local AI never takes a proxy.** If the computer has one in its settings, Bun would send even those words through it.
- **One tool after the other.** So he can say "One moment." before, and nothing happens twice.
- **Small local models are picky:** two messages in a row from the same side, or something from us in between, and they refuse. So those become one message.
- **A key that OpenAI ends early isn't the end.** He gets a new one and asks again. Only if there's none, somebody has taken the plan away, and the page asks
  for a new sign-in.
- **Not every AI can search the web.** Mistral can only do it in a format of its own, and local AI not at all. With those two, he still reads a page that
  somebody names, tells the weather, and finds the news on the front page of SRF, ARD or ORF. Their instructions say what they can't look up. Before that, the
  large local one tried up to seven pages, and then it made up who had won the last race, and until when a shop is open.
- **Local AI reads ahead.** Instructions and tools have about 4,000 tokens with Home Assistant, and a slow computer needs longer for them than for the answer.

## Local AI

- **He goes with what somebody already has,** and finds that by himself. He only looks once somebody opens that row, and only on this computer.
  - **Whatever is running,** also a program that nobody has heard of. He asks the system for all open ports (`listening.ts`) and each of them for a list of
    models (`find.ts`). For 39 ports on a Linux laptop, that takes less than a tenth of a second. Many programs pose as Ollama, such as KoboldCpp and LocalAI,
    so he only believes the one that says "Ollama is running" on its first page.
  - **Files on the disk,** if their program isn't open (`files.ts`): from Ollama, LM Studio, the Jan AI app (`jan.ai`), GPT4All, Docker, Hugging Face and llama.cpp. The
    beginning of a file says what's in it (`gguf.ts`). Our own server runs it right where it is. It never changes or deletes it, and what the server has read lies
    in a folder of our own.
  - **What only its own program can run:** then he says "Open Ollama". Of 18 models that many people have, llama.cpp accepts 13 of Ollama's files, and 9 of
    those have a form for tools. Mistral's have their eyes in the same file, and on newer Macs, Ollama has another format.
- **He suggests one, and says why** (`here.ts`): first what did well in the small test on this computer, then what's in memory, then what did well in our long
  test, then the largest one that should be fast. If nothing will do, he suggests his own one.
- **What somebody says to local AI stays here,** and where nobody can promise that, the page says so.
  - **Two kinds are sure to stay:** a file that our own server runs, and Ollama. Ollama also has models in its cloud, and one day a name can lead there. So every
    request asks for the one on this computer (`gemma4:latest:local`), and otherwise Ollama says no.
  - **What answers at a port proves nothing,** because at the end of a tunnel to another computer, everything looks the same. So each request first only opens its
    connection. Then the system says which program has the other end, and the words only go out if that's the real Ollama of this computer
    ([`only-ollama.ts`](local/only-ollama.ts)). It goes by the file that really runs, because a program can call itself whatever it wants. That takes about 25 ms
    for each request on a Mac, and 3 to 10 on Linux.
  - **What this protects from, and what not:** it's there for what happens without any bad intent, such as a tunnel to a stronger computer, a container, or another
    program at Ollama's port. Somebody who already controls the computer could put a wrong program into a file called `ollama`, but could also read everything that he
    remembers. As a service on Linux, Ollama is recognized by the name of its user and by the paths of all programs of that user, because the system doesn't show more. With any other user, he promises nothing, and everything else still works.
  - **All others can use other computers,** and don't say so in their answer: LM Studio with LM Link, vLLM with several machines, llama.cpp with RPC. A container also
    hides what's inside. With them, the page says "It may also use other computers", or that it could be a cloud if nobody knows the program.
  - **An AI that could send something on** begins with a memory of its own. It also gets nothing from Google until somebody says that it doesn't train.
  - Models that are in a cloud for sure don't show up at all, such as a program that passes on `gpt-6`.
- **What he brings himself:** one large file and llama.cpp's server. [`own-models.ts`](local/own-models.ts) says which one, for how much memory.
- **Before a download, he says whether it should be fast** (`speed.ts`). It's only an estimate from the graphics chip and the memory, because nobody can measure it
  without the model. We've only compared it with a Ryzen AI 9 / Radeon 890M laptop and an Apple M4 Mac. If the large one should be slow, he suggests the small one.
- **Somebody else's model gets a push towards tools, too,** because the server knows its signs. Each family needs its own (`signs.ts`). Of 24 sentences that need a tool,
  Qwen 3.5 with 4 billion numbers begins 11 with one by itself, and 21 with the push. For Mistral's Ministral 3 8B, it's 20 and 22, with a much smaller push. Of
  24 others, it's none for both.
- **To try all of that,** `local/made-up.ts` has a home full of made-up models. And try real programs, too: only those showed that KoboldCpp poses as Ollama.
- **It ends after a break,** and gives all of its memory back: 5 GB, and 17 GB for the large one. The next press starts it again while the person is still
  talking, in about a second on an Apple M4 Mac, and in three to seven on a Radeon 890M laptop. Where it takes that long, it only ends after
  four hours instead of 15 minutes.
- **If the computer runs short of memory,** it ends right after the conversation (`models/memory.ts`), freeing RAM for heavy workloads like rendering or compiling.
- **Whoever works at the same computer hardly notices it.** While it answers on a Ryzen AI 9 laptop, a page still scrolls with 60 pictures a second, and heavy
  calculations are 8 to 25 % slower. The graphics chip does nearly all of the work.
- **Nobody waits until it has read everything again.** That takes 3 to 14 seconds, and longer without a graphics chip. So the server keeps what it has read in a
  file beside the model (about 200 MB, and a gigabyte for the large one) and loads it in 0.03 to 0.2 seconds, at the start and after every conversation. Only his
  instructions and tools are in there. Without that, whoever pressed him right after a long conversation waited 9 seconds instead of 1.4.
- **Nothing that anybody has said gets into that file.** The server saves whatever it has read last. When somebody pressed him while he was still reading, that
  was what they'd talked about before (tried on 29 December 2026 with the small model). So only one request at a time goes to the server, and saving belongs to
  reading. Old files called `read.bin` get deleted at the next start.
- **A Boopler that may use other services than the rest has a file of its own,** because its AI has other tools. So it only reads them at its first press (12
  seconds on a Ryzen AI 9 laptop), and after that, the first word comes as fast as everywhere else (0.5 seconds). The three newest files stay, for a week at most.
- **A long conversation takes no more memory than a short one.** To go back to an earlier word, llama.cpp keeps copies of what it has read. By default, that's 32
  of them with 200 MB each for the large model, and it took 22 GB in the end. Now it's four, because each question makes up to three, and reading the beginning
  again makes one more. With two, he had to read everything again after every conversation.
- **A large home and long web pages both have room** (`room.ts`). His instructions with Home Assistant have 4,000 tokens, the names of 400 things another 3,500,
  and SRF's front page 10,000. A local AI had room for 16,000, so with a second page, every further question failed. Now his own models have room for 32,000,
  which takes about 300 MB more. That's enough for such a home with every service that we have, and 60 questions with a tool each (30,000). In Ollama and LM
  Studio, it stays at 16,000, because other models need much more memory for that. And a result gets at most 12,000 letters, all of them together 20,000, and
  less if the rest needs the room. A Ryzen AI 9 laptop needs 9 instead of 23 seconds for that page.
- **The names of everything at home cost him time only once.** After that, he loads all of it from a file, and the first word comes after 0.5 seconds with the
  large one on a Ryzen AI 9 laptop, and after 0.3 with the small one on an Apple M4 Mac, in every home. The last column is what the small one did right in a real Home
  Assistant:

  | Names | The large one reads (Ryzen AI 9) | The small one reads (Apple M4) | Wishes that went right, small one |
  | ----- | -------------------------------- | ------------------------------ | --------------------------------- |
  | none  | 4,700 tokens, 7.4 s              | 4,000 tokens, 6.6 s            | 8 of 16                           |
  | 47    | 5,200 tokens, 8.4 s              | 4,500 tokens, 7.6 s            | 13 of 16                          |
  | 201   | 6,600 tokens, 10.8 s             | 5,800 tokens, 10.0 s           | 12 of 16                          |
  | 383   | 8,200 tokens, 14.4 s             | 7,400 tokens, 13.0 s           | 11 of 16                          |

- **On a Mac, Ollama writes conversations to the disk,** in `~/Library/Caches/ollama`. It throws each one away 24 hours after its last use, and takes at most 10 %
  of the disk. Only the person can switch that off, with `OLLAMA_KV_CACHE_DISK_SIZE=0` ([Ollama's help](https://docs.ollama.com/faq#how-do-i-control-the-mlx-conversation-cache)).
- **Small models are too shy with tools.** They say "I've put milk on your list" and haven't done it, and nobody notices before they're in the shop. They know
  that they need a tool, they just like to talk first. Two things change that, and an AI that we don't know also has to pass a small test before he recommends
  it (`try-out.ts`).
  - **One sentence before each question** (`reminder.ts`). With OpenAI's small model, it changes nothing.
  - **A weight on the sign that begins a tool.** `balance.ts` shows it for 48 sentences: with the reminder, all that need a tool are at least 4 above the ones
    that don't, except goodbyes. So a weight in the middle is safe, and costs no time.
- **But that weight only counts where it helps** (`isSure` in `own.ts`). These are the places where it did harm:
  - **After "Shall I delete it?"** Somebody answered with "What's the capital of France?", and in 4 of 20 conversations, the small one with its short
    instructions deleted the appointment. Without the weight, a yes is 3 to 5 above zero there, and nearly everything else 2 to 16 below. The question stays open for
    two requests, and so long, there's no weight. Now it's 0 of more than 300.
  - **Right after a change.** It used the same tool up to seven times, and people waited 13 seconds. After a tool that only looks something up, it still
    gets the weight, but only once. In a long conversation, the large one otherwise asks "Should I delete it?" by itself, and people have to say yes twice. But
    with the weight every time, it tried seven web pages in a row.
  - **Right after its own words.** It would rather begin a tool than stop there, and three of eight "Thanks!" ended the conversation. So the sign that ends an
    answer gets the same weight. His answers are about as long as before (461 words instead of 495 for twelve questions). Now and then, one ends before its
    first word. Then he asks again without any weight.
- **Whoever goes round in circles has to talk in the end,** such as when it wants to ask about every single day of a weekly appointment. After seven steps, he
  tells it so, and our own model can't begin another tool then. If it gets stuck on a word ("dass ich sie erst erst erst"), its answer ends there.
- **What stands right before the question counts most.** So these sentences are there and not in the instructions, in this order (`reminder.ts`, and
  `beforeWords` in [`words.ts`](../computer-voice/words.ts)):
  1. **"If they want something done or noted, use the tool for it before you say a word."** For every AI at home, and only once. When it stood there twice before
     the first question, the large one switched off the light for "Ben, did you turn off the lights in the kitchen?".
  2. **"If they ask something that doesn't change, …, you know it yourself."** Only for small ones, see below. With it, the large one said who had won the last
     race, and it can't know that.
  3. **"If they call somebody else by name, …, use no tool."** Only for small ones, too, because with it, the large one no longer read web pages. Without it, the
     small one did something in 9 of 16 such cases, and now in 6 of 20. It stays quiet in the other 14, because its instructions say so. That part mustn't
     stand right before the question, because then it's also quiet after real ones, such as "And about Basel?".
     Both together, with three questions for Ben or Lena, two of them about the calendar that he has just read aloud: before, the small one was right in
     0 of 30 and used a tool in 20. Now it's right in 29 of 30, and the large one in 13 of 15.
     For the small one, "Lena, hast du das Licht … ausgemacht?" stays a weak spot.
  4. **The room.**
  5. **"Write numbers as digits, such as 42."** In words, local AIs get sums and times wrong: 27 times 14 was "two hundred and seventy-eight", and 14:00 was "half
     past one". As long as this was only in the instructions, the large one still got 5 of 28 sums wrong that somebody had asked in words.
  6. **"Reply in English."** The language has to come last. A room also has a German name, and with that behind it, the large one began up to 79 % of its answers
     to "How long do I boil an egg?" in German. Now it's none.
- **Never write the name of a tool into the instructions of a small one.** With "call end_conversation", it ended the conversation after a plain "Thanks!". And its
  most likely first word for a goodbye was that name, out loud. "End the conversation with your tool" is better. The large one also said "Goodbye!
  end_conversation", until "call" became "use the tool".
- **Small ones get shorter instructions** (`forSmall` in [`words.ts`](../computer-voice/words.ts)). The long ones say a lot about talking, and then they talk
  instead of doing something. That's for everything in Ollama, in LM Studio and at an address of its own, and for our own small model.

### Which model

Each one had the whole test below, on 29 December 2026. "First word" is the middle one of all answers without a tool.

| Model                 | Size    | Right      | First word   | On                | What we do with it                                                                                                                   |
| --------------------- | ------- | ---------- | ------------ | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Gemma 4 26B           | 14.2 GB | 37 of 37   | 0.5 s        | Apple M4          | From 32 GB of memory on. As good as OpenAI's small model (37 of 37). On a Ryzen AI 9 laptop, the first word comes after 0.5 to 1.1 s |
| Gemma 4 E4B           | 4.2 GB  | 137 of 148 | 0.2 s        | Ryzen AI 9 laptop | From 16 GB on. The page says that it makes more mistakes                                                                             |
| Ministral 3 8B        | 5.2 GB  | 33 of 38   | 0.3 s        | Ryzen AI 9 laptop | About as good, but writes two to three times slower                                                                                  |
| Qwen 3.5 9B           | 5.7 GB  | 8 of 19    | 0.9 s        | Ryzen AI 9 laptop | Not good enough, but it only had the old instructions                                                                                |
| Bonsai 27B, ternary   | 7.7 GB  | –          | 1.1 to 1.5 s | Ryzen AI 9 laptop | Too slow, and 33 seconds for the instructions                                                                                        |
| Apple's own, macOS 27 | –       | 12 of 38   | 2.8 s        | Apple M4          | Says "quiet" instead of turning on a lamp; not enabled                                                                               |

- **Before the reminder and the weight,** Gemma 4 E4B did 28 of 38 things right, and claimed most of the others. Now it doesn't do that any more, except now
  and then after a tool that failed.
- **The short instructions made the difference for small ones.** With the long ones, Gemma 4 E4B did 33 to 35 of 42 things right. In Ollama, which knows no
  weight, the same model did 16 to 19 of 42 with the long ones, and 60 of 74 with the short ones. The large one stays with the long ones: with the short ones,
  it did 49 of 54, and with the long ones everything.
- **The shorter a rule, the better the small one follows it.** With a long sentence about numbers in its instructions, it wrote words again, such as "um
  achtundvierzig Uhr" for 20:40.
- **With so many tools in front of it, the small one thinks that it needs one for everything.** "How long do I boil an egg?" was "I can't do that yet.", and it
  refused half of 24 everyday questions. Half a sentence right before the question (`reminder.ts`) helped the most, and now it answers 67 of 72. That
  sentence only talks about things that don't change. With "you know it yourself" for everything, it told people who had won the last race.
- **How bad is too bad?** Qwen 3.5 with 0.8 GB did 20 of 50 things right, and in the small test on the page (`try-out.ts`) 0 of 5, ten times out of ten.
- **What the small one still can't do:** it gives up after one wrong try. It often takes the right name, but adds "Küche" to a "Kitchen lamp", and then Home Assistant
  finds nothing. A stronger push after a failed try didn't help, because then it looked at the clock.
- **To choose first between talking and a tool** made it just as honest, but then it looked at the clock before every "Hello", and the first word came much later.

## Tests

```sh
mise exec -- bun run text-ais-check                                    # all formats against made-up AIs, a few seconds, no internet
```

The model-selection numbers above come from running 37 synthetic smart-home, calendar, and shopping-list prompts against candidate models and checking both accuracy and time to first word.
