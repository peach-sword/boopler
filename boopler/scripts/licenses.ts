import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

const bunNotice = `Bun and WebKit JavaScriptCore Notice
====================================

The bundled \`boopler\` executable is compiled with Bun (MIT License,
https://github.com/oven-sh/bun).

Bun statically links WebKit's JavaScriptCore engine, which is licensed under
the GNU Lesser General Public License version 2.1 (or later). The full text of
LGPL-2.1 is provided in LGPL-2.1.txt in this directory.

Source code for Bun and its WebKit fork is available at:
  - https://github.com/oven-sh/bun
  - https://github.com/oven-sh/WebKit
`;

const speechNotice = `boopler-speech Notice
=====================

The bundled \`boopler-speech\` executable is built from Rust source in
shared/computer-voice/program/ using permissive crates:
  - pokka-core (Apache-2.0, https://github.com/bgub/pokka)
  - tract-onnx (Apache-2.0 OR MIT)
  - realfft (MIT OR Apache-2.0)
  - serde, serde_json, base64 (MIT OR Apache-2.0)

Runtime models (Cohere Transcribe 2, Pokka Mini, Smart Turn 3.2, Silero VAD
6.3, Gemma 4, and llama.cpp's llama-server) are downloaded separately on user
opt-in and are not bundled inside this package.
`;

const exists = (path: string) => Bun.file(path).exists();

const copyIfPresent = async (from: string, to: string) => {
  if (await exists(from)) await cp(from, to);
};

const copyPackageLicenses = async (packageDir: string, target: string, seen: Set<string>) => {
  const manifestPath = join(packageDir, "package.json");
  if (!(await exists(manifestPath))) return;
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
    readonly dependencies?: Record<string, string>;
  };

  const resolvePackage = async (name: string) => {
    for (let current = packageDir; ; current = dirname(current)) {
      const candidate = join(current, "node_modules", name);
      if (await exists(join(candidate, "package.json"))) return candidate;
      const parent = dirname(current);
      if (parent === current) return undefined;
    }
  };

  const visit = async (name: string): Promise<void> => {
    if (seen.has(name)) return;
    seen.add(name);
    const folder = await resolvePackage(name);
    if (!folder) return;
    const files = (await readdir(folder, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && /^(licen[cs]e|copying|notice)/i.test(entry.name))
      .map((entry) => entry.name);
    for (const file of files)
      await cp(join(folder, file), join(target, `${name.replaceAll("/", "__")}-${file}`));
    const pkg = JSON.parse(await readFile(join(folder, "package.json"), "utf8")) as {
      readonly dependencies?: Record<string, string>;
    };
    for (const dependency of Object.keys(pkg.dependencies ?? {})) await visit(dependency);
  };

  for (const name of Object.keys(manifest.dependencies ?? {})) await visit(name);
};

/**
 * Collects the license texts and third-party notices required beside packaged
 * Boopler binaries (including Bun/WebKit JavaScriptCore LGPL-2.1, Inter OFL,
 * RemixCN/Lucide, bundled npm packages, and boopler-speech).
 */
export async function collectPackageLicenses(booplerRoot: string, madeDir: string) {
  const target = join(madeDir, "licenses");
  await rm(target, { recursive: true, force: true });
  await mkdir(target, { recursive: true });

  await writeFile(join(target, "BUN-AND-JAVASCRIPTCORE.txt"), bunNotice);
  await writeFile(join(target, "BOOPLER-SPEECH-NOTICE.txt"), speechNotice);
  await cp(join(booplerRoot, "scripts", "LGPL-2.1.txt"), join(target, "LGPL-2.1.txt"));
  await cp(
    join(booplerRoot, "app", "actions", "public", "fonts", "LICENSE-inter.txt"),
    join(target, "LICENSE-inter.txt"),
  );
  await cp(
    join(booplerRoot, "app", "ui", "public", "lib", "remixcn", "LICENSE"),
    join(target, "remixcn-LICENSE"),
  );
  await cp(
    join(booplerRoot, "app", "ui", "public", "lib", "remixcn", "THIRD_PARTY_NOTICES.md"),
    join(target, "remixcn-THIRD_PARTY_NOTICES.md"),
  );

  // Copy top-level project license/notices when built from a repo root that carries them.
  const repoRoot = dirname(booplerRoot);
  for (const name of ["LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md"])
    await copyIfPresent(join(repoRoot, name), join(target, name));

  const seen = new Set<string>();
  await copyPackageLicenses(booplerRoot, target, seen);
  await copyPackageLicenses(join(repoRoot, "devices"), target, seen);
  await copyPackageLicenses(repoRoot, target, seen);
  // In a nested monorepo layout, shared dependencies may live two levels up.
  if (basename(repoRoot) === "software") await copyPackageLicenses(dirname(repoRoot), target, seen);

  return target;
}
