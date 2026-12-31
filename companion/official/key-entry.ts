export const keyService = "butler-companion";

export type KeyEntry = {
  readonly label: string;
  readonly attributes: readonly (readonly [string, string])[];
};

export const keyEntry = (profileDir: string): KeyEntry => ({
  label: `Butler companion OpenAI key (${profileDir})`,
  attributes: [
    ["service", keyService],
    ["profile", profileDir],
  ],
});

export const describeEntry = (entry: KeyEntry) =>
  `"${entry.label}" in the Secret Service's default keyring, attributes ${entry.attributes
    .map(([name, value]) => `${name}=${value}`)
    .join(", ")}`;

export const isKeyShaped = (key: string) => /^sk-[A-Za-z0-9_-]{20,300}$/.test(key);

export const checkKeyShape = (key: string) => {
  if (!isKeyShaped(key))
    throw new Error(
      "that doesn't look like an OpenAI API key (sk-…, letters, digits, - and _ only); nothing was stored",
    );
  return key;
};

export const attributeArgs = (entry: KeyEntry) =>
  entry.attributes.flatMap(([name, value]) => [name, value]);

export const searchItemsArgs = (entry: KeyEntry) => [
  "--user",
  "--json=short",
  "call",
  "org.freedesktop.secrets",
  "/org/freedesktop/secrets",
  "org.freedesktop.Secret.Service",
  "SearchItems",
  "a{ss}",
  String(entry.attributes.length),
  ...attributeArgs(entry),
];

const objectPaths = (value: unknown) =>
  Array.isArray(value) && value.every((path) => typeof path === "string")
    ? value.length
    : undefined;

export const parseSearchItems = (stdout: string) => {
  const reply = (() => {
    try {
      return JSON.parse(stdout) as { readonly data?: unknown };
    } catch {
      return undefined;
    }
  })();
  const [unlockedPaths, lockedPaths] = Array.isArray(reply?.data) ? reply.data : [];
  const unlocked = objectPaths(unlockedPaths);
  const locked = objectPaths(lockedPaths);
  if (unlocked === undefined || locked === undefined) return undefined;
  return { stored: unlocked + locked > 0, locked: locked > 0 };
};

export const keyFromStdinLimit = 1024;

export const parseKeyFromChannel = (text: string) => {
  const key = text.trim();
  if (!isKeyShaped(key))
    throw new Error("the key the desktop app handed over doesn't look like an OpenAI API key");
  return key;
};
