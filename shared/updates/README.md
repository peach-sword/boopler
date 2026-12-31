# New programs for the Boopler

How he gets a new program over the Wi-Fi, agreed with the firmware team on 29 December 2026. It comes from `updates.boopler.ai`. **Nothing comes out yet,** because there's no key. The address and the keys are in [`source.ts`](source.ts) and nowhere else. Without a key, our software asks nobody and offers nothing.

| File                     | What it does                                                                                                     |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `source.ts`              | Our address and our public keys                                                                                  |
| `program.ts`             | Reads a signed program and checks what the chip checks, too                                                      |
| `offer.ts`               | Our software's part: fetches the newest one once a day, keeps it, and offers it to his Booplers                  |
| `stand-in.ts`            | A made-up address with a made-up key                                                                             |
| `check.ts`               | Whether only the right ones get through. Free: `mise exec -- bun shared/updates/check.ts`                        |
| `espressif-example.json` | A signature that Espressif's own `espsecure.py` has made. So the check doesn't only compare our code with itself |

## Where he asks

| How he works       | Where                                                                                                                    | What he trusts                                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| With a computer    | `https://<address>/boopler/manifest.json`                                                                                | `address` and `certificate` from his `program`, with the name `boopler.internal`. The same as for everything else |
| Without a computer | `https://updates.boopler.ai/boopler/manifest.json`. It's fixed in his program, so it can't change after the first series | The certificates in his program                                                                                   |

So with a computer, he talks to nobody else. And a brand-new one needs no extra field for it.

## What he gets

```json
{ "version": "1.2.3", "url": "/boopler/1.2.3.bin", "size": 1445888 }
```

- **The whole answer has at most 511 bytes.** `404` means that there's nothing.
- **`version`:** three numbers from 0 to 999.
- **`url`:** always on the host where this came from. It begins with `/boopler/`, ends with `.bin`, and in between are only letters, digits, `-`, `_` and single dots. At most 159 characters.
- **`size`:** exact to the byte, with the signature. At most 1,904,640, because his second firmware partition is that large. The first one is larger, but he needs room for it in both.
- He signs in nowhere, and he follows no redirect.

## When he takes it

He checks this in order, and stops at the first that isn't right:

1. `version` is higher than his own.
2. `size` fits into his free place, and the answer is as long as `size` says.
3. **His anti-rollback number isn't higher than the new one's.** It's in the first 40 bytes of the program. He has to look before he writes anything, because Espressif's own code only checks at the end.
4. The signature is ours.
5. The version in the program is the same as `version`.

**The new one only counts once it has reached his home,** or OpenAI if he works alone. Otherwise he goes back to the old one. After three times, he leaves this version alone.

**When he looks:** at most once a day, and right after somebody has set him up. On battery, only after a conversation. If somebody presses him in between, that goes first.

## What our software does

- **It looks once a day,** and when it starts. The request says nothing about the person.
- **It's quiet if nobody answers.** Many a computer is offline now and then, and our address may not answer yet. Then it tries again every hour and writes nothing into its log. If our address says that there's nothing, it looks again the next day. Only a real problem gets into the log, such as a program that we haven't signed.
- **It only keeps what's ours:** made for his chip, small enough, signed with one of our keys, and with the version that was announced. The last good one stays until the next one is here as a whole.
- **It checks it again at every start,** and then keeps it in its memory. So nobody can swap the file afterwards.
- **Everybody in the home network can fetch it,** without a sign-in. It's the same file that everybody can have from our address, and the update image itself is not encrypted.

**To try it,** `mise exec -- bun main.ts --made-up-updates` in [`../../boopler`](../../boopler/README.md) offers a made-up program 1.2.3. A real Boopler would refuse it.

**Tried on 29 December 2026:** Espressif's emulated ESP32-C3 took a real program from our real software, over the encrypted connection, and started it. Without the lock, and never on a real board.

## How we bring one out

1. Build it with a higher `version`. The build stops above 1,638,400 bytes before the signature. Then four blocks of 64 KB stay free.
2. Sign it: `espsecure.py sign_data --version 2`.
3. Put it onto `updates.boopler.ai` as `/boopler/<version>.bin`, and only then change `manifest.json`.

- **Never the same version twice.** If one is bad, the older program comes again with a higher version.
- **If the anti-rollback number goes up,** the same program comes once more, with a higher anti-rollback number and a higher version: ship the fix first, then bump the anti-rollback number.
- **If his program ever outgrows the two-partition layout,** a transitional small program comes through this same file. After that, the small and the large one ask at paths of their own, such as `/boopler/large/manifest.json`. So this one always stays for Booplers with two places of today's size. Our software only knows this one so far.
- **Later:** a switch for people who don't want updates by themselves. With a computer, our software then offers nothing.
