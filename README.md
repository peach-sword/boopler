# Boopler

**Boopler** is a voice button for your home that runs its companion software on your own computer. Press the button, ask a question, or control devices at home using either your own cloud AI account (OpenAI / ChatGPT, Claude, Mistral, OpenRouter) or a local model running on your computer.

> **Hardware status:** The Boopler hardware device is in development and not shipping yet. You can run the companion software, try its built-in practice mode, and inspect or build the code today.

## What's in this repository

| Folder                                                | What it contains                                                                                                                                                                                                                           |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [`boopler/`](boopler/README.md)                       | Desktop companion app, browser UI, local runtime, and packaging scripts                                                                                                                                                                    |
| [`phone/`](phone/README.md)                           | Native iOS wrapper for onboarding and pairing                                                                                                                                                                                              |
| [`companion/official/`](companion/official/README.md) | Standalone companion runtime, audio turn loop, and CLI                                                                                                                                                                                     |
| [`shared/`](shared/)                                  | Shared v3 conversation engine, pairing, local/cloud text AI, local speech, smart-home & app connections (Home Assistant, Shelly, LG TV, Sonos, Google Calendar/Gmail, macOS Calendar/Reminders/Messages, MCP), updates, and offline checks |
| [`boop/`](boop/README.md)                             | TypeScript transport, pairing, audio framing, and ring-light primitives                                                                                                                                                                    |
| [`protocol/`](protocol/README.md)                     | Public Boopler v3 wire protocol specification                                                                                                                                                                                              |

Adding devices by their own pairing code isn't part of this repository; Home Assistant, Shelly, LG TV, Google, macOS apps, and MCP connectors are included. Sonos is also supported through Sonos's Early Access MCP service, which Sonos may change or end at any time without notice (see [`shared/connections/SONOS.md`](shared/connections/SONOS.md)).

## Requirements

Tools are pinned in [`mise.toml`](mise.toml):

- [mise](https://mise.jdx.dev/)
- Bun `1.5.0`
- `gitleaks` `8.30.1` (for local secret scanning)
- Rust toolchain (only needed when packaging desktop bundles with `boopler-speech`)

Run all Bun commands through `mise exec -- bun ...`.

## Quick start

Install dependencies and run the desktop companion locally in an isolated folder and port:

```sh
mise install
mise exec -- bun install --frozen-lockfile
(cd boopler && mise exec -- bun install --frozen-lockfile)

cd boopler
mise exec -- bun run start \
  --port 19000 \
  --booplers-port 18543 \
  --folder "$HOME/.cache/boopler-try" \
  --only-this-computer \
  --practice scripts/pretend.json
```

Then open `http://127.0.0.1:19000` in your browser.

## Build and checks

```sh
mise exec -- bun run typecheck
mise exec -- bun run lint
mise exec -- bun run format:check
mise exec -- bun run check:leaks
mise exec -- gitleaks git --redact --no-banner
mise exec -- bun run checks:offline
mise exec -- bun run build
```

Enable the pre-push secret and leak check hook once per clone:

```sh
git config core.hooksPath .githooks
```

## Security

Please report security issues privately — see [SECURITY.md](SECURITY.md).

## License

This code is licensed under the **Apache License, Version 2.0** ([LICENSE](LICENSE)). See [NOTICE](NOTICE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for attributions and third-party notices.

The license does not include permission to use the name **"Boopler"** or the **Boopler logo and icon files** (see [NOTICE](NOTICE)).
