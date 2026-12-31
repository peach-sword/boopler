# Boopler desktop companion, private V0.1

The official companion. One tap on a paired button opens a continuous conversation over
[protocol v3](../../protocol/puck-protocol-v3.md): people talk, pause and interrupt, and Boopler
answers, until a second tap, a goodbye or 30 quiet seconds after its last answer. It has two voices:

- **Practice voice**, the default: a stand-in for OpenAI on this computer. Pairing, talking, tools and
  every failure can be tried without an account. It opens no outgoing connection, reads no key and costs
  nothing. It answers each sentence with the same kind of practice sentence.
- **Live mode**, only with `--provider live`: OpenAI's GPT-Live 1.2, with the desktop operator's own
  project key from the OS credential store. It spends their API credit. See "Live mode".

Nothing here is released yet. An older phone app, which sends one question at a time over `/v2/session` or
`/v1/turn`, is told to update (`update-required`) and starts no provider. The code for such questions
is still here for this repository's own measurements: see
[Older question turns](#older-question-turns---old-turns).

## What runs where

| Part                     | What it does                                                                                                    |
| ------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `main.ts`                | The `start`, `pair`, `remove`, `list`, `key` and `fixtures` commands                                            |
| `listen.ts`              | The HTTPS listener `start` runs with the chosen provider                                                        |
| `profile.ts`             | Pairing and removal; reading the profile and matching credentials is `shared/pairing.ts`                        |
| `key-store.ts`           | The hidden key prompt and the key's entry in the OS credential store                                            |
| `key-entry.ts`           | The key's Secret Service identity and shape check                                                               |
| `control.ts`             | A local socket in the profile folder, so `pair` and `remove` reach a running companion                          |
| `tools.ts`               | Opens the shared tool hub for the official route; the `google` commands                                         |
| `web-search.ts`          | Web search through OpenAI's Responses API with the same project key                                             |
| `trial-usage.ts`         | The allowance all trial starts share, read from the usage record                                                |
| `usage-store.ts`         | Records each answer's and transcription's usage and cost in `usage.json`                                        |
| `usage-file.ts`          | Where that record is and how its entries are named, for whoever only reads it                                   |
| `usage-lock.ts`          | Lets one process at a time change a profile's record, and is free again after a crash                           |
| `conversation-engine.ts` | One conversation: GPT-Live, the text model, the tools and the shared rules in `../../shared/v3-conversation.ts` |
| `live-agent.ts`          | Work GPT-Live hands over: finds the words it belongs to, runs the text model and its tools                      |
| `speech-parts.ts`        | Cuts GPT-Live's pieces of text into spoken parts                                                                |
| `backend-work.ts`        | Every paid request beside the voice: asks the allowance first, records the cost after                           |
| `responses.ts`           | The text model on OpenAI's Responses API                                                                        |
| `month-allowance.ts`     | What this month still allows, of USD 200                                                                        |
| `live-fixture.ts`        | The practice voice, and the scripted stand-in for the checks                                                    |
| `live-conversation.ts`   | One GPT-Live 1.2 session: its start, sound, close and cost                                                      |
| `live-protocol.ts`       | What a GPT-Live start asks for, and what OpenAI has to confirm before sound goes out                            |
| `live-budget.ts`         | Turns a session's allowance into the time by which it has to close                                              |

The files for older question turns are `turns.ts`, `provider.ts`, `simulated-provider.ts`, `realtime*.ts`,
`early-answer.ts`, `trial-budget.ts` and `streaming-check.ts`.

Nothing here imports the simulator, the phone app, the bench or the internal app;
`software/.oxlintrc.json` fails the lint check if it does.

## How a conversation works

`openLiveConversation` in `live-conversation.ts` is the connection to GPT-Live, and
`conversation-engine.ts` connects it to the paired button, the tools and the memory.

- **One conversation, one session.** Sound goes in without a break, also through pauses and while
  Boopler speaks. OpenAI alone decides when to speak. Boopler detects no speech, ends no question, asks
  for no answer and never reconnects by itself.
- **Time ends nothing.** Only a start or a close that takes over 15 s, and the money the caller
  allows, are limited. The session is asked to close early enough to stay within that money.
- **Confirmed before any sound.** OpenAI has to report the model, low eagerness, 16 kHz sound, no
  storage and client delegation as asked. If one differs or is missing, the session closes.
- **No turn events.** OpenAI doesn't say when a question or an answer is complete, or that one was
  interrupted. The caller gets the sound, the pieces of text and the delegations as they come.
- **GPT-Live decides whose words count**, when it answers and when it stops. Whatever it answers was meant for
  Boopler and keeps the conversation open. The host doesn't check that. The protocol says
  [why](../../protocol/puck-protocol-v3.md#pauses-early-answers-and-people-nearby).
- **Interrupting.** The first word that OpenAI writes down while Boopler speaks makes it silent at once, and the
  rest of the old answer isn't played. It's the same code as in Boopler Private
  ([protocol, section 5](../../protocol/puck-protocol-v3.md#voice-interruption)).
- **Work** that GPT-Live hands over says only that there is something to do. Boopler takes the newest words
  that somebody said before it, or that Boopler has answered since. It gives them to OpenAI's text model
  (`gpt-6-luna`) and runs the tools that model asks for through the shared tool host. If nobody said anything
  new, nothing is started. If OpenAI starts work of its own, the session closes.
- **Questions** ("Which file did you mean?") come from the text model, in its own words. The voice asks them, and
  the answer is an ordinary request. The host asks none.
- **The goodbye.** The text model calls `end_conversation`, or the host hears a clear goodbye itself
  ([protocol, section 7](../../protocol/puck-protocol-v3.md#7-ending-by-voice-and-tools)).
- **Memory.** The next conversation starts with notes from the earlier ones, also after a restart
  ([protocol, section 10](../../protocol/puck-protocol-v3.md#10-memory)). They belong to one button, its
  pairing and one API key, and never mix with Boopler Private's. The desktop's Memory card shows and clears
  them.

### Tools

The voice never runs a tool. The text model picks one, and the shared tool host (`../../shared/tool-hub.ts`) runs it at once within its configured limits.

- **Calendar.** With a linked Google Calendar (`google sign-in`) and `--calendar-device <id>`,
  that one button may list, add and delete events through the shared adapter (`../../shared/google-calendar.ts`). Only events
  Boopler made in the current trial carry its label and may be deleted; tokens stay in the
  companion's protected file and never reach the model or the log. Another button, or a session
  with another project key, can't reach the calendar.
  With `--calendar-mode bound` ("Your calendar") that button uses the
  linked calendar normally instead: it lists, finds and reads events, and adds, moves, renames and
  deletes any event in that one calendar (`../../shared/calendar-bound.ts`). A change with an unclear result blocks further ones, also after a
  restart, until the companion's own reads settle it.
  Without the flag the trial's limits stay.
- **Other MCP servers.** Reviewed servers (`../../shared/connector-store.ts`) are saved in `connectors.json` in the
  profile folder with mode 600. The companion loads the attached ones that were approved with its
  current project key at start; only their enabled tools exist in the session. Apps and plugins of
  a ChatGPT account aren't available to a project key.
- **Web.** `web_search` asks OpenAI's Responses API (`gpt-6-luna` with its `web_search` tool) with
  the same project key. The text model gets a short summary with the sources' hosts, or why there is no
  answer. `web_fetch` reads a
  public page itself and refuses private addresses, credentials in the address and redirects to a
  private address.
- **Folder.** `--workspace <folder>` lets the session list, read and search files in that one
  folder, and nothing more: the change tools don't exist in that session. Only with
  `--workspace-changes` as well may it write, copy, move, rename and delete files there, and
  undo its last change; each change is recorded first in the hub's journal in the profile folder.
  The desktop app passes `--workspace-changes` only after its own checkbox for that folder is on.

### What it costs

Every session is in `usage.json` before OpenAI is asked for it, with the caller's opaque conversation
name. OpenAI's running totals update that one record, and its final total settles it.

- **Price:** USD 0.05 a minute, by the second, with silence. A started session costs at least 15 s,
  which count toward its length. The record keeps the reported time, not the charged minimum.
- **Unknown stays unknown.** Without a final total, the record keeps the least it cost and counts as
  incomplete. `live.settle` in `usage-store.ts` takes a later total, also after a restart. A start
  that OpenAI refused after it was sent is unknown too, because OpenAI doesn't say that it's free.
- **Other work** a conversation pays for, such as a backend model or a search, has its own record. It
  has to name the most it can cost before it starts.
- **No record, no session.** If `usage.json` can't be read or saved, nothing opens, and a running
  session takes no more sound and closes. That also holds when another part of Boopler couldn't save.
- **Only priced time.** If OpenAI reports paused or video time, the session closes and its cost stays
  open, because those have other prices. The record keeps that mark. No later total settles it, only
  the amount from OpenAI's usage page, recorded with `reconcile` (see "Trial report").
- **One profile, several programs.** Each save adds its own changes to what the file has by then, one
  program at a time. A session is checked against the allowance and saved in one such step, so two
  can't open for one conversation or spend the same money. The lock is the empty file `usage.lock`.
- **This month's limit.** A conversation opens only if everything Official spent this month, with unknown
  costs at their most, leaves room under USD 200. It's closed before it can pass that. The person then hears
  that usage has stopped, not that nobody talked. The desktop warns at USD 150.
  A conversation whose final total never came, such as after a lost connection or a crash, counts as
  USD 10, all it was allowed to spend, also after a restart. OpenAI's total or `reconcile` frees the rest
  (see "Trial report").
- **Tests** share the credit of `trial-usage.ts` with the Realtime route, and only one test program
  at a time has it: a second one on the same profile doesn't start, whichever route it uses. The lock
  is the empty file `trial.lock`, which is free again when the program ends or crashes. Within one
  program both routes use one store. An open session or charge holds both, and a session also waits
  for a Realtime turn that isn't over or has a report due.

## Development launch

All commands run with Bun from `mise.toml`.

1. Install dependencies: `mise exec -- bun install --frozen-lockfile`.
2. Prepare a mode-700 profile folder outside any Git checkout with its own CA (`ca.crt`, `ca.key`)
   and server certificate (`companion.crt`, `companion.key`) naming `127.0.0.1` and any private IPv4
   address you bind to (`boopler/program/certificates.ts` generates these automatically when using
   the unified Boopler program).
3. Pair each button (see Pairing). Then start the companion:

   ```sh
   mise exec -- bun companion/official/main.ts start --profile-dir ~/.config/butler-companion
   ```

   It listens on `https://127.0.0.1:8443` and prints one JSON line per event. For a private LAN
   device add `--mode private --bind 192.168.1.20` and allow port 8443 on the private network only.
   Stop it with Ctrl-C.

Start it again after a restart of the machine or the process: the listener reopens and the paired
buttons work again without new pairing. Only one companion may run per profile folder; a second
`start` refuses while the first one answers on the control socket.

### Later: start at login

Not part of this build. The handoff for the installer ticket: the companion runs as the adult's
own user, never as root, with the same `start` command.

- Linux: a systemd user unit (`~/.config/systemd/user/butler-companion.service`, `Restart=on-failure`,
  enabled with `systemctl --user enable --now`), so it starts at login and its log goes to the
  user journal.
- macOS: a LaunchAgent in `~/Library/LaunchAgents` with `RunAtLoad`.

Each needs a trial on a real machine: start before the network is up, sleep and wake, a changed
private address, and log rotation.

## Pairing

Pairing and removal are local commands run by the desktop's operator, under the same OS user that
runs the companion. The profile folder must belong to that user, be mode 700 and lie outside any
Git checkout; every command refuses another folder.

| Command                                                                    | Effect                                                                                    |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `pair --profile-dir <folder> --label kitchen`                              | Pairs a new button and prints its credential once                                         |
| `pair --profile-dir <folder> --label kitchen --credential-file <new file>` | Same, but writes the credential to a new mode 600 file outside Git instead of printing it |
| `remove --profile-dir <folder> --device b-1a2b3c4d`                        | Removes one button. Its credential gets 401 from then on                                  |
| `list --profile-dir <folder>`                                              | Shows each paired button's ID, pairing time and label; never a credential or digest       |

Each pairing makes a new random 256-bit credential. The companion keeps only its SHA-256 digest;
the credential itself is shown or written once and can't be shown again. To replace a lost or
leaked credential, remove the button and pair it again.

If the companion is running, `pair` and `remove` tell it through the control socket and wait for
its answer. `remove` reports success only after the running companion has dropped the button and
cancelled that button's active turn, so a removed button can't receive an answer that was still
pending. If no companion runs, the change waits in the device list for the next start.

### Where the state lives, and how to reset it

| File in the profile folder | Holds                                                          | Mode     |
| -------------------------- | -------------------------------------------------------------- | -------- |
| `devices.json`             | Per button: ID, label, credential SHA-256 digest, pairing time | 600      |
| `ca.crt`, `ca.key`         | The companion's own CA; `ca.crt` goes to each button           | 644, 600 |
| `companion.crt`, `.key`    | The companion's HTTPS certificate and key                      | 644, 600 |
| `calendar-pending.json`    | A calendar change whose result is unknown: its title and times | 600      |
| `control.sock`             | Only while the companion runs: the local pairing socket        | 600      |
| `devices.lock`             | Only while `pair` or `remove` runs                             | 600      |
| `phone-logs/`              | The phone app's diagnostic batches and `receipts.jsonl`        | 700, 600 |
| `logs/companion.jsonl`     | The companion's own log lines, and `.1` once it passes 2 MB    | 700, 600 |

To renew `companion.crt` under the same CA while `ca.crt` is valid, issue a new server certificate
signed by `ca.key`, replace `companion.crt` / `companion.key`, and restart: paired buttons keep working.

To unpair every button, stop the companion and delete `devices.json`. To start over completely,
stop the companion and delete the whole profile folder, then repeat the launch steps; every button
then needs the new `ca.crt` and a new credential. To drop the stored phone logs, stop the
companion and delete `phone-logs/`.

The companion writes every log line to `logs/companion.jsonl` as well as to its output, because
the desktop app reads only status lines from that output. The lines are the same safe
diagnostics: counts, times, codes and IDs, never audio, words, keys or tokens. The file also names
no folder of this computer: a path inside the profile is kept relative to it, such as
`phone-logs`, and any other value with a path, such as a system error message, is kept as
`[private path]`. Failures that matter, such as `usage-store-write-failed`, carry a system code
such as `EACCES` for that reason. At 2 MB the file moves to `companion.jsonl.1`, replacing the
older one, so the folder holds at most 4 MB. A folder or file that can't be prepared or written
is reported once and doesn't stop the companion. To drop it, stop the
companion and delete `logs/`.

## Logs and privacy

Standard output is one JSON line per event: `listening`, `rejected`, the gateway's `v3-*` lines
(start, open, interruption, end, metrics), the adapter's `official-*` lines (work, tools by name,
goodbyes, failures), `live-*` lines (settings, faults, close), `usage-*` lines and
`devices-reloaded`. No line holds sound, words, a credential or digest, a key, a label or the caller's
address. In its profile folder the companion writes only the paired buttons, the cost record, the
memory, the tools' own files and the phone logs below.

`start` has no option to record spoken transcripts and opens no transcript log file; it only accepts
an optional in-process observer callback.

### Phone logs

Clients can upload bounded diagnostic batches at `POST /v1/logs` with the paired credential
(`shared/phone-log-route.ts`, `shared/phone-log-store.ts`, `shared/phone-log.ts`). An unknown or
removed credential gets 401. Batches land in `<profile folder>/phone-logs/`. The contract allows
only codes, IDs, timings, counts and device facts: no audio, words, credentials or addresses.

## Live mode

Live mode sends the sound of the room to OpenAI while a conversation is open, and plays GPT-Live's
answers. It spends API credit on the desktop operator's own OpenAI account: start it only with the account
holder's approval. Engineering and review use the practice voice and a made-up key;
only the account holder handles the real key.

### Enter the key (once, on the desktop)

From the repository root (or the butler package root in a monorepo), as the OS user that runs the companion, with
the profile folder from "Development launch":

```sh
mise exec -- bun run companion:official key set --profile-dir ~/.config/butler-companion
```

It asks, on the terminal:

```text
OpenAI project key for Boopler (input hidden; paste it, then press Enter):
```

Paste the project key and press Enter. Nothing shows while you type or paste. It then says where
it stored the key, such as
`Stored the key (164 characters) as "Butler companion OpenAI key (/home/ada/.config/butler-companion)" …`.

The command writes one item to the Linux Secret Service's default keyring (on most desktops the
login keyring of GNOME Keyring or KWallet), and nothing anywhere else:

| Field      | Value                                                                          |
| ---------- | ------------------------------------------------------------------------------ |
| Label      | `Butler companion OpenAI key (<profile folder>)`                               |
| Attributes | `service` = `butler-companion`, `profile` = the profile folder's absolute path |
| Secret     | The key                                                                        |

- The key goes to `secret-tool` on its standard input. It never appears in a command argument,
  the profile folder, a file, the companion's output or log, or on the phone.
- `key set` runs only in a terminal: a key piped in from a script is refused, so it can't end up
  in shell history.
- Running `key set` again replaces the stored key. `key status --profile-dir <folder>` says
  whether a key is stored and never shows it.
- When the Secret Service can't be reached, such as a stopped keyring, `key status`, `key set`
  and `key remove` stop with exit code 1 and say so, instead of reporting that no key is stored.
- `key status` also finds a key in a locked keyring and says the keyring is locked. It asks the
  Secret Service which entries match (`SearchItems`), which never unlocks or reads the key.
- These key commands work on Linux with a Secret Service, `secret-tool` (from libsecret) and
  `busctl` (from systemd). On macOS they stop before looking for those tools and say so: there the
  desktop app keeps the key with the macOS Keychain and hands it to `start --key-stdin`. Boopler
  supports macOS and Linux only.
- On Linux, these key commands share the Secret Service entry with desktop frontends using the same
  profile path. On macOS, desktop apps seal the key via the macOS Keychain; these CLI commands don't
  read that sealed file.

### Start live mode

```sh
mise exec -- bun run companion:official start --profile-dir ~/.config/butler-companion \
  --mode private --bind 192.168.1.20 --provider live
```

`192.168.1.20` stands for the desktop's own private address. The companion then listens on
`https://192.168.1.20:8443`, which is the phone's Companion address; allow port 8443 for the private
network only. Pairing, certificates and phone logs work as in fixture mode. Without
`--provider live` the companion starts in fixture mode and never reads the key.

At start it reads the key once from the Secret Service and refuses to start if none is stored. It
keeps the key in memory only while it runs, and sends it only to OpenAI's own address:
the command has no option to change it. Its `listening` line shows
`"providerHost":"api.openai.com"`, the voice model, its eagerness and the text model.

With `--key-stdin`, live mode instead reads the key once from its standard input and doesn't
touch the Secret Service. That is how the desktop app hands over the key it holds, on a private
pipe: the key never appears in an argument or a file. `--key-stdin` refuses a terminal and
needs `--provider live`.

### Stop, and remove the key

- Stop the companion with Ctrl-C (or SIGTERM). A running turn is cancelled and its session closed.
- Remove the key:

  ```sh
  mise exec -- bun run companion:official key remove --profile-dir ~/.config/butler-companion
  ```

  If the key's keyring is locked, the desktop asks you to unlock it first. Afterwards the command
  checks that no matching entry is left, locked or not, and exits with code 1 if one is, or if
  the Secret Service can't be reached. A live start with the key in a locked keyring that stays
  locked also exits with code 1. A live companion that's still running keeps the key in memory until it stops,
  so stop it too. To make the key useless everywhere, also revoke it on the OpenAI dashboard.

- Go back to fixture mode by starting without `--provider live`.

## Older question turns (`--old-turns`)

**History.** Earlier versions accepted single questions over `/v2/session` or `/v1/turn` using
`gpt-realtime-2.1-mini`. Current clients use protocol v3 (`/v3/session`); `--old-turns` remains
available only for legacy offline compatibility checks (`companion/official/streaming-check.ts` and
`companion/official/vad-check.ts`).

The offline fixture answer `fixtures/answer.wav` ("This is your desktop companion. I heard your
question.", 3.4 s, mono 16 kHz, verified against `fixtures/answers.json`) was generated offline with
eSpeak NG 1.52.0; the WAV is static audio data and no eSpeak NG code ships here.

## Licence and dependencies

This folder is part of the open-source Boopler software alongside `../../shared/` and
[`../../protocol/puck-protocol-v3.md`](../../protocol/puck-protocol-v3.md). It adds no npm
dependency of its own: it uses Bun (MIT), Node's built-in modules, and Bun's built-in WebSocket to
talk to the documented OpenAI GPT-Live and Responses APIs directly. On Linux it invokes
`secret-tool` (libsecret) as a separate process without linking it. Using live mode falls under
OpenAI's terms for the account holder whose API key it uses.
