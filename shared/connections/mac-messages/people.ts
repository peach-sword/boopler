// Whom somebody means, and under which number. All of the contacts stay on this Mac. The AI only gets the names that
// fit.

/** A number or an address of somebody, with the word that the contacts have for it, such as "Mobile". */
export type Way = { readonly label: string; readonly to: string };
export type Person = {
  readonly name: string;
  readonly nickname?: string;
  readonly ways: readonly Way[];
};

const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
/** Names that sound the same, because he only hears them: Marc and Mark, Yann and Jan, Müller and Mueller. */
const soundOf = (name: string) =>
  name
    .replace(/ph/g, "f")
    .replace(/ck|[cq]/g, "k")
    .replace(/[yj]/g, "i")
    .replace(/[ae]i/g, "ai")
    .replace(/([aou])e/g, "$1")
    .replace(/w/g, "v")
    .replace(/tz|z/g, "s")
    .replace(/(?!^)h/g, "")
    .replace(/(.)\1+/g, "$1");

// People say "my mom", and their contacts say "Mama".
const family = [
  "mom mum mommy mummy mama mami mutti mother mutter",
  "dad daddy papa papi vati father vater",
  "grandma granny oma omi grosi grossmami grandmother grossmutter",
  "grandpa granddad opa opi grosspapi grandfather grossvater",
].map((names) => names.split(" "));

/** Everybody who can be meant with this name. Somebody called exactly that comes before a Samuel. */
export const peopleNamed = (people: readonly Person[], wanted: string): readonly Person[] => {
  const all = plain(wanted)
    .split(" ")
    .filter((word) => word && !["my", "mein", "meine", "meiner", "meinem"].includes(word));
  const fits = (words: readonly string[], isSame: (name: string, word: string) => boolean) =>
    people.filter(({ name, nickname = "" }) => {
      const names = plain(`${name} ${nickname}`).split(" ");
      return words.length > 0 && words.every((word) => names.some((one) => isSame(one, word)));
    });
  // "DM Sam" sometimes arrives as "M-Sam". So what's too short for a name only counts if it helps.
  for (const words of [all, all.filter((word) => word.length > 2)])
    for (const isSame of [
      (name: string, word: string) => name === word,
      (name: string, word: string) =>
        family.some((names) => names.includes(word) && names.includes(name)),
      (name: string, word: string) => word.length > 2 && name.startsWith(word),
      (name: string, word: string) => soundOf(name) === soundOf(word),
    ]) {
      const found = fits(words, isSame);
      if (found.length) return found;
    }
  return [];
};

// The number of a country, and whether people leave out a 0 at the beginning when they put that number in front.
const countries: Readonly<Record<string, readonly [code: string, zero?: "keeps its 0"]>> = {
  AT: ["43"],
  AU: ["61"],
  BE: ["32"],
  CA: ["1"],
  CH: ["41"],
  CZ: ["420"],
  DE: ["49"],
  DK: ["45"],
  ES: ["34"],
  FI: ["358"],
  FR: ["33"],
  GB: ["44"],
  GR: ["30"],
  HU: ["36"],
  IE: ["353"],
  IT: ["39", "keeps its 0"],
  LI: ["423"],
  LU: ["352"],
  NL: ["31"],
  NO: ["47"],
  NZ: ["64"],
  PL: ["48"],
  PT: ["351"],
  SE: ["46"],
  US: ["1"],
};

/** As Messages writes it: `+41791234567` for `079 123 45 67`, and an address in small letters. */
export const handleOf = (written: string, region = "") => {
  if (written.includes("@")) return written.trim().toLowerCase();
  const number = written.replace(/\(0\)/g, "").replace(/[^\d+]/g, "");
  if (number.startsWith("+")) return number;
  if (number.startsWith("00")) return `+${number.slice(2)}`;
  const [code, zero] = countries[region.toUpperCase()] ?? [];
  // A short one, such as 117 or that of a shop, belongs to this country alone.
  if (!code || number.length < 7) return number;
  // Some people write the country without a plus.
  if (number.startsWith(code) && number.length > 10) return `+${number}`;
  return `+${code}${zero ? number : number.replace(/^0/, "")}`;
};

/** The ways to reach somebody that a message can take. With numbers, their addresses don't count. */
export const waysTo = ({ ways }: Person, region?: string): readonly Way[] => {
  const all = ways
    .filter(({ label }) => !/fax|pager/i.test(label))
    .map(({ label, to }) => ({ label, to: handleOf(to, region) }));
  const each = [...new Map(all.toReversed().map((way) => [way.to, way])).values()].toReversed();
  const numbers = each.filter(({ to }) => !to.includes("@"));
  const mobiles = numbers.filter(({ label }) => /mobil|iphone|handy|natel|cell/i.test(label));
  return mobiles.length ? mobiles : numbers.length ? numbers : each;
};
