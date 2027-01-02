# Third-Party Notices

This repository is licensed under the Apache License, Version 2.0 ([LICENSE](LICENSE)).

## Name, logo, and third-party brand assets (not covered by Apache-2.0)

- **Boopler name and logos:** The Apache-2.0 license does not include permission to use the name "Boopler" or the Boopler logo and icon files (`boopler/window/icon.*`, `boopler/app/actions/public/icon.svg`, `phone/icon/*`), except as described in [NOTICE](NOTICE).
- **Google Sign-In mark:** `boopler/app/actions/public/google.avif` is Google LLC's brand asset, included solely for the "Sign in with Google" button in accordance with [Google Identity Branding Guidelines](https://developers.google.com/identity/branding-guidelines). It is not licensed under Apache-2.0.

## Bundled in source

| Component                               | Path                                                 | License                   | Notes                                                                                                                                                                                                                                                                                        |
| --------------------------------------- | ---------------------------------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inter font                              | `boopler/app/actions/public/fonts/inter.woff2`       | SIL Open Font License 1.1 | Full text in `boopler/app/actions/public/fonts/LICENSE-inter.txt` (no Reserved Font Name)                                                                                                                                                                                                    |
| RemixCN UI components                   | `boopler/app/ui/public/`                             | MIT                       | Full text in `boopler/app/ui/public/lib/remixcn/LICENSE`                                                                                                                                                                                                                                     |
| Lucide icons (via RemixCN)              | `boopler/app/ui/public/lib/icons.tsx`                | ISC                       | Attribution in `boopler/app/ui/public/lib/remixcn/THIRD_PARTY_NOTICES.md`                                                                                                                                                                                                                    |
| `jonas`, `lea` and `vera` voice prompts | `shared/computer-voice/program/voices/*.safetensors` | Apache-2.0                | Synthetic voices designed with Qwen3-TTS-12Hz-1.7B-VoiceDesign (`https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign`, Apache-2.0) and encoded for Pokka Mini (`encode_voice`, Apache-2.0). No recording was used to design these voices.                                            |
| Samples of OpenAI's voices              | `boopler/app/actions/public/voices/*.mp3`            | Output of the OpenAI API  | AI-generated speech, made with our own API key by `boopler/scripts/voices.ts`. OpenAI assigns its rights in the output to the customer (`https://openai.com/policies/services-agreement/`, 4.1). The voices themselves belong to OpenAI, and the samples only let people choose one of them. |

## Direct JavaScript / TypeScript dependencies

All direct dependencies are pinned to exact versions in `package.json`, `boopler/package.json`, and `phone/package.json`.

- **Root shared dependencies:** `@anthropic-ai/sdk` (MIT), `@modelcontextprotocol/client` (Apache-2.0), `zxing-wasm` (MIT).
- **Desktop app (`boopler/`):** `remix` (MIT), `@peculiar/x509` (MIT), `reflect-metadata` (Apache-2.0), `electron` (MIT, dev/packaging), `@electron/packager` (BSD-2-Clause, dev/packaging).
- **Phone app (`phone/`):** `expo`, `expo-*`, `react`, `react-native`, `react-native-webview` (MIT).
- **Build-only transitive note:** `lightningcss` (MPL-2.0) is used only during build/bundling when present in Expo/Metro tooling and is not shipped in Boopler runtime binaries.

## Rust crates (`shared/computer-voice/program/`)

The local speech binary (`boopler-speech`) is built from Rust source using permissive crates listed in `shared/computer-voice/program/Cargo.lock`, including:

- `pokka-core` (Apache-2.0, `https://github.com/bgub/pokka`)
- `tract-onnx` (Apache-2.0 OR MIT)
- `realfft` (MIT OR Apache-2.0)
- `serde`, `serde_json`, `base64` (MIT OR Apache-2.0)

All crates in `Cargo.lock` are licensed under `Apache-2.0`, `MIT`, `BSD-2-Clause`, `0BSD`, `Zlib`, `Unlicense`, or `Unicode-3.0`.

## Packaged executables (`boopler/scripts/package.ts`)

When packaging standalone desktop builds:

- The `boopler` binary is compiled with **Bun** (MIT, `https://github.com/oven-sh/bun`), which statically links **WebKit JavaScriptCore** (**LGPL-2.1-or-later**, `https://github.com/oven-sh/WebKit`).
- `boopler/scripts/licenses.ts` copies `BUN-AND-JAVASCRIPTCORE.txt`, `LGPL-2.1.txt`, `BOOPLER-SPEECH-NOTICE.txt`, `LICENSE-inter.txt`, RemixCN/Lucide notices, root `LICENSE`/`NOTICE`/`THIRD_PARTY_NOTICES.md`, and every bundled npm package's license file into `resources/licenses/` inside the packaged app.

## Downloaded runtime models (not bundled in Git)

Users may opt in at runtime to download third-party models into their local data directory. None of these weights are committed to this repository:

- **Cohere Transcribe 2 / Nano** (Apache-2.0)
- **Pokka Mini** (Apache-2.0; incorporates Kyutai Mimi under CC-BY-4.0)
- **Smart Turn 3.2** (BSD-2-Clause)
- **Silero VAD 6.3** (MIT)
- **Gemma 4** (Apache-2.0)
- **llama.cpp (`llama-server`)** (MIT)
