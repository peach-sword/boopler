# Boopler Agent Guide

This repository contains the open-source desktop, companion, phone, and shared software for Boopler.

## Tooling

- Bun `1.5.0` and `gitleaks` `8.30.1` are pinned in [`mise.toml`](mise.toml). Run every Bun command as `mise exec -- bun ...`.
- Pin every direct dependency to an exact version (`bunfig.toml` sets `exact = true`) and commit the matching `bun.lock`. CI installs with `--frozen-lockfile`.
- The Rust binary in `shared/computer-voice/program/` is built only when packaging desktop builds (`boopler/scripts/package.ts`).

## Required checks

Run these before opening or updating a pull request:

| Gate                    | Command                                          |
| ----------------------- | ------------------------------------------------ |
| Secret scan             | `mise exec -- gitleaks git --redact --no-banner` |
| Privacy & policy scan   | `mise exec -- bun run check:leaks`               |
| Commit history scan     | `mise exec -- bun run check:leaks:history`       |
| Type checking           | `mise exec -- bun run typecheck`                 |
| Linting (warnings fail) | `mise exec -- bun run lint`                      |
| Formatting check        | `mise exec -- bun run format:check`              |
| Offline self-checks     | `mise exec -- bun run checks:offline`            |
| Desktop runtime build   | `mise exec -- bun run build`                     |

Enable the pre-push secret and leak hook once per clone:

```sh
git config core.hooksPath .githooks
```

## Public repository rules

- **No secrets or personal data:** Never commit API keys, OAuth client secrets (`client_secret_*.json`), TLS private keys, pairing files (`devices.json`, `auth.json`), personal machine paths, or private network names.
- **Public commit identities only:** Commit author and committer email addresses (and any `Co-authored-by` / `Signed-off-by` trailers) must be `hello@boopler.ai` or a GitHub noreply address (`*@users.noreply.github.com` or `noreply@github.com`). `check:leaks:history` and `.githooks/pre-push` enforce this.
- **No Git LFS:** Keep repository assets lightweight; do not add Git LFS pointers.
- **Names, logos, and third-party marks:** The Apache-2.0 license does not include the name "Boopler" or its logo/icons. Never advertise third-party certification marks (such as "Matter", "Works with Sonos", "Works with LG", or "Works with Shelly") in UI strings or documentation.
- **Licensing & notices:** Code is licensed under Apache-2.0 (`LICENSE`). Keep `NOTICE`, `THIRD_PARTY_NOTICES.md`, and `boopler/scripts/licenses.ts` updated whenever dependencies, fonts, voices, or bundled components change.
- **Bilingual copy:** User-facing UI copy supports English and Swiss German (use `ss`, never `ß`).
