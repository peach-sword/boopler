# Security Policy

## Reporting a vulnerability

Please **do not** report security vulnerabilities in public issues or pull requests.

Email **hello@boopler.ai** with:

- A clear description of the issue and its impact
- Steps to reproduce or a minimal proof of concept
- Affected files, versions, or commit SHAs

We will acknowledge receipt and coordinate a fix before public disclosure.

## Secrets and privacy hygiene

This repository enforces secret and privacy checks locally (`.githooks/pre-push`) and in CI (`.github/workflows/checks.yml`). Never commit API keys, TLS private keys, pairing databases (`devices.json`), OAuth client secrets, or personal machine data.
