import { readdir, readFile } from "node:fs/promises";
import { extname, join, relative, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");

const skippedDirs = new Set([
  ".git",
  "node_modules",
  "build",
  "out",
  "target",
  "ios",
  "android",
  "assets",
]);

const textExtensions = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
  ".cjs",
  ".json",
  ".md",
  ".txt",
  ".css",
  ".html",
  ".svg",
  ".sh",
  ".toml",
  ".rs",
  ".swift",
  ".podspec",
  ".lock",
  ".yml",
  ".yaml",
  ".c",
  ".h",
  ".d.ts",
]);

const textBasenames = new Set([
  "LICENSE",
  "NOTICE",
  "Cargo.lock",
  ".gitignore",
  ".oxlintrc.json",
  ".oxfmtrc.json",
  ".gitleaks.toml",
  "pre-push",
]);

const allowedBinaries = new Set([
  "boopler/app/actions/public/fonts/inter.woff2",
  "boopler/phone/overview.webp",
  "boopler/window/icon.icns",
  "boopler/window/icon.png",
  "companion/official/fixtures/answer.wav",
  "phone/icon/dark.png",
  "phone/icon/light.png",
  "phone/modules/boopler-air/ios/boopler.webp",
  "shared/computer-voice/program/voices/jonas.safetensors",
  "shared/computer-voice/program/voices/lea.safetensors",
  "shared/computer-voice/program/voices/vera.safetensors",
  "shared/rooms/overview.webp",
]);

const forbiddenFilePatterns: readonly RegExp[] = [
  /(?:^|\/)\.env(?:\..+)?$/,
  /\.(?:key|pem|crt|p12)$/i,
  /(?:^|\/)(?:devices\.json|auth\.json|client_secret_[^/]+\.json|\.DS_Store)$/,
];

const isVoiceSample = (rel: string) =>
  /^boopler\/app\/actions\/public\/voices\/[a-z]+-(?:en|de)\.mp3$/.test(rel);

const isAllowedBinary = (rel: string) =>
  rel.endsWith(".avif") || isVoiceSample(rel) || allowedBinaries.has(rel);

const isTextFile = (rel: string) => {
  const base = rel.split("/").at(-1) ?? "";
  if (textBasenames.has(base)) return true;
  return textExtensions.has(extname(base).toLowerCase());
};

const stripUrlsAndCode = (line: string) =>
  line.replaceAll(/https?:\/\/[^\s)>]+/g, "").replaceAll(/`[^`]*`/g, "");

const isForbiddenFilename = (rel: string) =>
  !rel.endsWith(".env.example") && forbiddenFilePatterns.some((pattern) => pattern.test(rel));

const isAllowedCommitEmail = (raw: string) => {
  const email = raw.trim().toLowerCase();
  return (
    email === "hello@boopler.ai" ||
    email === "noreply@github.com" ||
    /^(?:\d+\+)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?@users\.noreply\.github\.com$/.test(email)
  );
};

const checkCommitIdentity = (
  shortSha: string,
  authorEmail: string,
  committerEmail: string,
  body: string,
  findings: string[],
) => {
  const allowedNote = "(only hello@boopler.ai or GitHub noreply addresses are allowed)";
  if (!isAllowedCommitEmail(authorEmail)) {
    findings.push(`disallowed author email: ${shortSha} ${allowedNote}`);
  }
  if (!isAllowedCommitEmail(committerEmail)) {
    findings.push(`disallowed committer email: ${shortSha} ${allowedNote}`);
  }
  for (const line of body.split(/\r?\n/)) {
    const match = /^(?:co-authored-by|signed-off-by|reviewed-by|acked-by):.*<([^>\s]+)>\s*$/i.exec(
      line.trim(),
    );
    if (match?.[1] && !isAllowedCommitEmail(match[1])) {
      findings.push(`disallowed commit trailer email: ${shortSha} ${allowedNote}`);
    }
  }
};

const checkTextContent = (rel: string, content: string, prefix: string, findings: string[]) => {
  if (content.startsWith("version https://git-lfs.github.com/spec/v1")) {
    findings.push(`Git LFS pointer file found: ${prefix}${rel}`);
  }

  // Never flag this scanner's own regex definitions.
  if (rel === "scripts/check-leaks.ts") return;

  if (
    /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----\r?\n[A-Za-z0-9+/=]{20,}/.test(
      content,
    )
  ) {
    findings.push(`embedded PEM private key: ${prefix}${rel}`);
  }

  const lines = content.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const lineNo = index + 1;

    if (/(?:^|[\s"'`(])\/(?:home|Users)\/(?!ada\b|me\b|user\b|you\b)[A-Za-z0-9._-]+\//.test(line)) {
      findings.push(`local home path: ${prefix}${rel}:${lineNo}`);
    }

    if (/\b[a-z0-9-]+\.ts\.net\b/i.test(line)) {
      findings.push(`tailnet hostname: ${prefix}${rel}:${lineNo}`);
    }

    if (/\bprojects\/butler\b/i.test(line)) {
      findings.push(`stale monorepo path: ${prefix}${rel}:${lineNo}`);
    }

    if (rel.startsWith("boopler/app/locales/") && /\bmatter\b/i.test(line)) {
      findings.push(`trademarked standard name in UI locale: ${prefix}${rel}:${lineNo}`);
    }

    if (
      (rel.endsWith(".md") && rel !== "THIRD_PARTY_NOTICES.md" && rel !== "AGENTS.md") ||
      rel.startsWith("boopler/app/") ||
      rel.startsWith("phone/src/")
    ) {
      const prose = stripUrlsAndCode(line);
      if (/\bMatter\b/.test(prose)) {
        findings.push(`trademarked standard name in UI or prose: ${prefix}${rel}:${lineNo}`);
      }
    }
  }
};

const walk = async (dir: string, out: string[]) => {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(dir, entry.name);
    const rel = relative(root, full).split("\\").join("/");
    if (entry.isDirectory()) {
      if (skippedDirs.has(entry.name)) {
        if (entry.name === "assets" && rel !== "phone/assets") {
          await walk(full, out);
        }
        continue;
      }
      await walk(full, out);
      continue;
    }
    if (entry.isFile()) out.push(rel);
  }
};

const runGit = async (args: readonly string[]) => {
  const proc = Bun.spawn(["git", ...args], { cwd: root, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).arrayBuffer(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed (${exitCode}): ${stderr}`);
  }
  return new Uint8Array(stdout);
};

const scanWorkingTree = async (findings: string[]) => {
  const files: string[] = [];
  await walk(root, files);
  files.sort();

  for (const rel of files) {
    if (isForbiddenFilename(rel)) {
      findings.push(`forbidden filename: ${rel}`);
      continue;
    }

    const full = join(root, rel);
    if (!isTextFile(rel)) {
      if (!isAllowedBinary(rel)) {
        findings.push(`unexpected binary file: ${rel}`);
      }
      const head = Buffer.from(await Bun.file(full).slice(0, 80).arrayBuffer()).toString("utf8");
      if (head.startsWith("version https://git-lfs.github.com/spec/v1")) {
        findings.push(`Git LFS pointer file found: ${rel}`);
      }
      continue;
    }

    const content = await readFile(full, "utf8");
    checkTextContent(rel, content, "", findings);
  }
  return files.length;
};

const scanCommitRange = async (revspec: string, findings: string[]) => {
  const decoder = new TextDecoder();
  const revList = decoder
    .decode(await runGit(["rev-list", revspec]))
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  let blobsScanned = 0;

  for (const sha of revList) {
    const shortSha = sha.slice(0, 12);

    // Check commit author, committer, and commit message for private paths/hosts and disallowed emails.
    const rawMeta = decoder.decode(
      await runGit(["show", "-s", "--format=%an%x00%ae%x00%cn%x00%ce%x00%B", sha]),
    );
    const [authorName = "", authorEmail = "", committerName = "", committerEmail = "", body = ""] =
      rawMeta.split("\0");
    checkCommitIdentity(shortSha, authorEmail, committerEmail, body, findings);
    checkTextContent(
      "<commit-metadata>",
      [authorName, authorEmail, committerName, committerEmail, body].join("\n"),
      `${shortSha}:`,
      findings,
    );

    // Inspect every added/modified/copied/renamed path in this commit (including merge commits via -m).
    const diffRaw = decoder.decode(
      await runGit([
        "diff-tree",
        "-m",
        "--no-commit-id",
        "--name-status",
        "-r",
        "--root",
        "-z",
        sha,
      ]),
    );
    const tokens = diffRaw.split("\0");
    const changedPaths = new Set<string>();

    for (let i = 0; i < tokens.length;) {
      const status = tokens[i];
      if (!status) {
        i += 1;
        continue;
      }
      if (status.startsWith("R") || status.startsWith("C")) {
        const dest = tokens[i + 2];
        if (dest) changedPaths.add(dest);
        i += 3;
      } else {
        const path = tokens[i + 1];
        if (path && !status.startsWith("D")) changedPaths.add(path);
        i += 2;
      }
    }

    for (const rel of changedPaths) {
      if (isForbiddenFilename(rel)) {
        findings.push(`forbidden filename: ${shortSha}:${rel}`);
        continue;
      }

      const modeLine = decoder.decode(await runGit(["ls-tree", sha, "--", rel])).trim();
      // Skip missing paths, symlinks (120000), and gitlinks (160000).
      if (!modeLine || modeLine.startsWith("120000 ") || modeLine.startsWith("160000 ")) continue;

      const bytes = await runGit(["cat-file", "-p", `${sha}:${rel}`]);
      blobsScanned += 1;

      if (!isTextFile(rel)) {
        if (!isAllowedBinary(rel)) {
          findings.push(`unexpected binary file: ${shortSha}:${rel}`);
        }
        const head = decoder.decode(bytes.subarray(0, 80));
        if (head.startsWith("version https://git-lfs.github.com/spec/v1")) {
          findings.push(`Git LFS pointer file found: ${shortSha}:${rel}`);
        }
        continue;
      }

      checkTextContent(rel, decoder.decode(bytes), `${shortSha}:`, findings);
    }
  }

  return { commits: revList.length, blobs: blobsScanned };
};

const main = async () => {
  const args = process.argv.slice(2);
  const findings: string[] = [];

  if (args.includes("--history")) {
    const { commits, blobs } = await scanCommitRange("HEAD", findings);
    if (findings.length > 0) {
      console.error(`check:leaks --history failed with ${findings.length} finding(s):`);
      for (const finding of findings) console.error(`  - ${finding}`);
      process.exit(1);
    }
    console.log(
      `check:leaks --history passed (${commits} commit(s), ${blobs} blob(s) scanned, 0 findings).`,
    );
    return;
  }

  const rangeIndex = args.indexOf("--range");
  if (rangeIndex !== -1) {
    const revspec = args[rangeIndex + 1];
    if (!revspec) {
      console.error("Missing revspec after --range");
      process.exit(1);
    }
    const { commits, blobs } = await scanCommitRange(revspec, findings);
    if (findings.length > 0) {
      console.error(`check:leaks --range ${revspec} failed with ${findings.length} finding(s):`);
      for (const finding of findings) console.error(`  - ${finding}`);
      process.exit(1);
    }
    console.log(
      `check:leaks --range ${revspec} passed (${commits} commit(s), ${blobs} blob(s) scanned, 0 findings).`,
    );
    return;
  }

  const count = await scanWorkingTree(findings);
  if (findings.length > 0) {
    console.error(`check:leaks failed with ${findings.length} finding(s):`);
    for (const finding of findings) console.error(`  - ${finding}`);
    process.exit(1);
  }
  console.log(`check:leaks passed (${count} files scanned, 0 findings).`);
};

await main();
