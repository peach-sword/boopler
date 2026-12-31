const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .replace(/ß/g, "ss")
    // A transcript can hold any of the product's three names.
    .replace(/boopler|buttler/g, "butler")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

// Whether the words only repeat what Boopler said, in the same order. A shorter match is no proof:
// "am Donnerstag" can be the answer to a question that names Thursday.
export const repeatsButler = (heard: string, said: string, leastWords = 3) => {
  const words = wordsOf(heard);
  if (words.length < leastWords) return false;
  return ` ${wordsOf(said).join(" ")} `.includes(` ${words.join(" ")} `);
};
