# Sonos

Somebody clicks "Sonos", signs in there, and says "Play SRF 3 in the kitchen." He uses Sonos's own server for AIs,
[Sonos 27mcp](https://tech-blog.sonos.com/posts/sonos-27mcp/). It's there since September 2026, and it's free.

**What leaves the home:** The AI hears which rooms somebody has, and what's playing. Sonos hears what to do, and nothing of what somebody said.

## May we do that?

**Yes, with five rules.** They come from Sonos's [addendum for AIs](https://www.sonos.com/legal/mcp-addendum) and its
[Early Access Terms](https://www.sonos.com/legal/early-access-terms), read on 29 December 2026.

- **He is an "AI assistant" in their sense:** "a third party AI product or service (such as Claude or ChatGPT) that connects to Sonos 27mcp on
  Your behalf, at Your direction." People talk to one "through its own app, device, or interface".
- **Sonos wants nothing from us for that.** It "does not require a separate account, developer registration, or commercial relationship".
- **They have no rule about the name.** But they describe a row like ours: people take the access away "by disconnecting the Sonos integration from
  within the Third Party AI Assistant's own account or connections settings".

The five rules:

1. **Never go by an older list of its tools.** They forbid "a cached, hardcoded or previously retrieved set of Tool names, descriptions or
   parameters" (4.3, and once more in 7). [How he keeps to that](#a-new-list-in-every-conversation).
2. **Never write "Works with Sonos".** That's [a program of its own](https://www.sonos.com/en-us/works-with-sonos). The row says "Sonos", without
   the logo.
3. **The landing page doesn't mention it.** "Purchasing decisions should not be made on the basis of the expectation that the Early Access Feature
   is, or will continue to be, available".
4. **Tell people that it can end.** Sonos may stop it "at any time and without notice". The page says so before somebody signs in.
5. **Only say what's true about German.** "MCP is initially available in English only." So the German page says that everything is in English there.
   He himself [understands German wishes](#what-was-tried).

**Please read both texts again before the launch.** Sonos tells its customers about changes, and not us.

## A new list in every conversation

- **He asks for it when a conversation begins,** and once when the program starts, so the page can show it. It's never in a file.
- **Nothing goes out to Sonos before the new list is there.** Until then, the AI still sees the last one. Mostly nobody has finished their first
  sentence by that time. If the AI picks something that's different in the new list, nothing happens, and it hears that its tools are new.
- **The MCP package keeps lists, too,** for up to a day if a service allows it. `cacheMode: "refresh"` in [`service.ts`](service.ts) turns that off.
- **Without any list,** such as after a start without a network, the AI gets one tool of ours: `see_what_it_can_do`. It brings the list, or says
  what's wrong.
- **The voice hears our own words** instead of the names of all tools: "play and stop music and radio on the speakers at home".

All of that depends on `inOurWords` in [`connections.ts`](connections.ts). The next service with such a rule only needs its own words there.

## The sign-in

- **He registers by himself,** and somebody says yes on Sonos's own page. It only opens after a click, because it's in English.
- **A key counts for an hour.** He gets the next one by himself, and it's in the keyring like all others.
- **Disconnecting only deletes the key here.** Sonos has no address where he could give it back.

## When Sonos ends it

If its address answers with 404 or 410, he takes that for the end. Whoever clicks the row reads it, and then the row goes. Whoever uses it reads it,
too, and can take it off the list. The AI says it in one sentence. A day later the row is back, in case it was only a mistake there. Every other
error counts as a bad moment.

## What was tried

On 29 December 2026, with four made-up speakers, German names for the rooms, and the real names and descriptions of all 34 tools, as
[somebody has recorded them](https://github.com/ghchinoy/SonosFlow/blob/main/docs/official-mcp-tools.json). Each request to Sonos took 0.3
seconds, and the real one needs 0.2 to 0.6:

| What                                                                 | Result                                                                 |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 39 wishes in German and English, twice each, with `gpt-6-luna` alone | 78 of 78 right. Half of them took 2.7 seconds or less                  |
| 8 spoken wishes with the real voice                                  | It handed over all 8. Without Sonos, it said at once that it can't     |
| "Mach SRF 3 an in der Küche", with lamps and a TV at home            | At first, 4 of 26 turned a lamp on instead. Since then, 18 of 18 right |

The lamp was our mistake: it was told to show "SRF 3", went on, and nobody told the AI that a lamp can't show anything. Now he does nothing then, and
says why ([`skills.ts`](devices/skills.ts)).

- **He doesn't know in which room he is.** "Play SRF 1." started in the first room of the list, every time.
- **He can't stop the music later.** There's no tool for that, and he says so.

**Nobody has tried it with a real Sonos yet.** These things only a real one shows:

- whether its page comes back to the program after the sign-in,
- what it says after a change or a mistake. Nobody has written that down, so the made-up one guesses,
- how well he hears somebody while music is playing.

## Try it without a Sonos

From `boopler/`:

```sh
mise exec -- bun run dev --port 9020 --booplers-port 8543 --folder ~/.cache/boopler-dev --only-this-computer --made-up-sonos
```

It prints the address of a second page, which shows what the four speakers are playing. `mise exec -- bun shared/connections/check.ts Sonos`
runs only the checks for this.
