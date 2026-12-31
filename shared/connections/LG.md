# TVs by LG

Somebody clicks "LG TV" and says yes with its remote. From then on, he turns the TV on and off, makes it louder, and puts on Netflix. Nobody
types anything in, and nobody needs an account.

**What leaves the home:** He talks to the TV directly. But the AI that somebody has given him hears what the TV is called, what's on, and which
apps and channels it has.

Some TVs by Philips and Hisense work directly via pairing codes when the optional device bridge is present.

## May we do that?

**Likely. But LG's own words are about something slightly different.** Read on 29 December 2026:

- **It's LG's own way for other people's apps.** LG publishes the [Connect SDK](https://connectsdk.com) for it, and
  [its code](https://github.com/ConnectSDK/Connect-SDK-Android-Core) is under Apache 2.0. Everything here comes from there, except for one question:
  whether the TV is on.
- **Somebody at LG sends people there.** On 7 June 2023, they wrote in LG's forum:
  ["Currently, only Connect SDK supports connecting external devices."](https://forum.webostv.developer.lge.com/t/connecting-mobile-apps-to-lg-webos-tv/3082)
- **But LG speaks of mobile apps.** The Connect SDK is "an open source framework that connects your mobile apps with multiple media device platforms."
  Ours is a program on a computer, and nobody at LG has said anything about that.

**It may end with the year 2027.** LG writes on the same page: "Connect SDK will be officially deprecated as of December 31, 2027. After this date, no
further maintenance or updates will be provided." LG doesn't say whether its TVs stop listening then. An update could do that at any time.

1. **Please look at [LG's page](https://connectsdk.com) again on 1 October 2027.** That leaves three months to find another way, or to take the row off the page.
2. **Never write "works with LG" anywhere,** not on the page, not on the box, not in an ad. The row in our software is called "LG TV", and that's all.
3. **Take what you need from the code on GitHub, and nothing from the website.** Its
   [terms](https://connectsdk.com/en/latest/terms-and-conditions.html) don't allow anybody to use its texts and pictures in a business.

Our code is our own, and none of LG's is in it. So no licence has to come along. The address on LG's website for questions is `developer@lge.com`. A clear
yes from there would turn "likely" into "certain".

## What the TV needs

- **It's on while somebody adds it.** One that's off doesn't answer.
- **It talks with encryption.** LG's own code knows no other way. Home Assistant also reaches older TVs, from webOS 2 on, without encryption. We don't.
- **Some need "LG Connect Apps"** in their network settings. [Home Assistant](https://www.home-assistant.io/integrations/webostv/) writes that, and it talks to
  the same TVs.
- **To turn it on, its settings have to allow that,** also according to Home Assistant. Until 2024 it's "Turn on via Wi-Fi", under General and
  "Mobile TV On". From 2025, it's "Wake on LAN", under Support and "IP control settings". With a cable, it works better than over Wi-Fi.

If the TV doesn't go on, he says which setting is missing.

## How it works

- **[`lg/`](devices/lg/) translates.** To everybody else in our software, the TV looks like a direct device. So
  [the same rules](devices/plans.ts) count for it, and the AI needs no other tools. The next maker gets a folder like this one.
- **He finds the TV in two ways.** First he asks everybody at home, and a TV answers. But a firewall such as `ufw` drops such answers, because they come
  from an address that he hasn't talked to. Omarchy has it switched on. So if nobody answers, he knocks where TVs listen, at each address at home. He
  only does that after a click on the page, or once when a TV doesn't come back after he has turned it on.
- **He asks for eleven permissions and no more.** They're in [`talk.ts`](devices/lg/talk.ts). He can't type anything on the TV, and can't move its pointer.
- **He only talks to the TV when somebody wants something from it.** After five quiet minutes, he hangs up.
- **The key goes to this TV alone.** He remembers its certificate when somebody adds it, as LG's code does. Another device at the same address gets nothing.
  LG's code expects the same key in the certificates of many TVs, so he also looks at the number that the TV gives itself.
- **He compares the certificate himself,** on the same line that the key goes through later. Bun can't do that with one that has run out: it would refuse
  the TV, or trust everybody. So he opens the encrypted line, looks, and only then lets Bun's WebSocket through it.
- **A TV that's off may still listen.** Then the request for "off" would turn it on. So he asks first whether it's on, and only sends it then.
- **After an update, a TV can have a new certificate.** Then he only goes on after a new yes on its screen, and the page has a button for that.
- **The key is in `tvs.json` in the profile's folder,** and only this user can read it. It's no use outside of the home, and nobody can do more with it
  than the TV has asked about. The keyring can be closed, and the TV has to work then, too.
- **If somebody takes him off the TV's own list,** he doesn't ask again by himself, or a question would come up in the middle of a film. The page says
  that the TV doesn't let him in any more, and has a button for it.
- **If somebody takes the TV off his list,** he deletes the key. The TV still has "Boopler" on its own list, because he can't take himself off there.

## Try it without a TV

A made-up one says yes to everybody who asks. It prints what it gets to hear:

```sh
mise exec -- bun shared/connections/devices/lg/stand-in.ts          # one TV
mise exec -- bun shared/connections/devices/lg/stand-in.ts --two    # two TVs without a name, so somebody has to choose
mise exec -- bun shared/connections/devices/lg/stand-in.ts --no     # it says no, and with --wait it says nothing
```

Then start our program in another terminal, from `boopler/`. With `--made-up-tvs`, it doesn't look for real ones:

```sh
mise exec -- bun run dev --port 9020 --booplers-port 8543 --folder ~/.cache/boopler-dev --only-this-computer --made-up-tvs
```

`mise exec -- bun run connections-check` has all of it, too: a no, two TVs, a TV that falls asleep, and one that has forgotten him.

## What's known

- **Nobody has tried it with a real TV yet.** The first try belongs to somebody who stands in front of the TV. The made-up one answers like the real ones
  that [Home Assistant's library](https://github.com/home-assistant-libs/aiowebostv) (Apache 2.0) knows and
  [its people have recorded](https://github.com/home-assistant/core/issues/193166). At first, it only answered as LG's code reads, and one number too many in
  its "hello" hid that no real TV would have been found.
- **While a TV starts,** it lets nobody in for a moment, also not with the right key. He tries again for up to 20 seconds.
- **Search and waking up were tried between two made-up computers,** with the real ports, a VPN, and a standard Linux desktop `ufw` firewall.
- **OpenAI's small text model** did the right thing in 127 of 128 tries in English and German, with a TV that has 45 apps and 300 channels. Once, it opened
  the TV's list of apps for one that isn't there, and said so. At first, it gave up on "SRF 2", because the TV calls it "SRF zwei HD". Now it gets the
  nearest names, and an order to try again.
- **With many sound bars,** he can only make it louder or quieter. The TV says whether it can do more.
- **After a change of its address,** the first try can fail. He looks for it right after that.
- **From the Boopler alone, without a computer,** it would likely work, too. Somebody has [a program for an ESP32](https://gist.github.com/renssies/691f9acc6eb91fd90ffa62da3777ef63)
  that talks to such a TV. Whether there's room for it beside everything else is only calculated.
