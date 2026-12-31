// How long he waits before he answers, and which words count while he speaks himself.

const words = (list: string) => new Set(list.trim().split(/\s+/));
const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * How long it has to be quiet before he may speak, in milliseconds. His answer is hardly ever there any sooner, so the first one costs
 * nothing. Somebody who goes on later than that interrupts him, and then he answers all of it. But a sentence that he breaks off sounds
 * worse than a third of a second more, so in doubt he waits.
 *
 * The recognizer writes a mark after every whole sentence. So without one, nobody is done, whatever it sounds like. With one, only the sound
 * tells, because most sentences that somebody only began get a mark, too.
 */
export const waitMs = ({ done, text }: { readonly done: number; readonly text: string }) => {
  const hasEnd = /(?<!\.)[.?!]["”»)]*$/.test(text.trim());
  if (!hasEnd) return 2_500;
  if (done >= 0.9) return 800;
  if (done >= 0.7) return 950;
  return done >= 0.25 ? 1_150 : 1_500;
};

const listening = words(`
  mhm mhmm mm hm hmm aha ah oh okay ok ja jaja genau klar gut super stimmt yeah yep yes right sure cool wow uh huh
`);

/** Somebody only shows that they listen, such as with "Mhm". He goes on then. */
export const onlyListens = (text: string) => {
  const said = wordsOf(text);
  return said.length > 0 && said.length <= 3 && said.every((word) => listening.has(word));
};

// One of these is enough to stop him.
const stops = words(`
  stop stopp halt warte moment nein nee wait no hey boopler buttler butler danke thanks genug enough ruhe quiet
`);

const quieting = words(`
  stop stopp halt ruhe still ruhig quiet genug enough shut psst hör
`);
const waiting = words(`
  warte wait moment augenblick sekunde hold
`);
const besideThem = words(`
  sei be auf it up on talking einen eine a one nur just kurz mal doch endlich bitte please jetzt now hey boopler buttler butler
`);
const isOnly = (text: string, ...lists: readonly ReadonlySet<string>[]) => {
  const said = wordsOf(text);
  const isIn = (word: string) => lists.some((list) => list.has(word));
  return said.some(isIn) && said.every((word) => isIn(word) || besideThem.has(word));
};

/**
 * Somebody only wants him to be quiet, such as with "Stopp!" or "Sei bitte still". If he's talking, no AI has to think about it. Our own small
 * one answered "Stop!" with "I don't know what you mean", and once it tried to switch off the light. "Stop the music" is a wish, and not this.
 */
export const onlyStops = (text: string) => isOnly(text, quieting, waiting);
/** Somebody only wants him to wait, such as with "Moment". That never means the music or the blinds. */
export const onlyWaits = (text: string) => isOnly(text, waiting);

const wholeWords = /[\p{L}\p{N}]+(?:['’]\p{L}+)*/gu;
const plain = (word: string) => word.toLowerCase().replaceAll("ß", "ss").replaceAll("’", "'");

/**
 * What somebody said into his own words. The microphone can hear him, too, and then his words come first. They are the ones that also
 * follow each other in what he said. The recognizer gets a few of them wrong, but three others in a row are somebody else's.
 *
 * `hasHim`: this microphone does hear him. Then a single word proves nothing, unless it's a clear one such as "stop".
 */
export const newWords = (text: string, said: string, hasHim: boolean) => {
  const own = [...said.matchAll(wholeWords)].map(([word]) => plain(word));
  const all = [...text.matchAll(wholeWords)];
  const heard = all.map(([word]) => plain(word));
  // The last word can be cut off.
  const follows = (at: number) =>
    own.some(
      (word, index) =>
        index > 0 &&
        own[index - 1] === heard[at - 1] &&
        (word === heard[at] || (at === heard.length - 1 && word.startsWith(heard[at]!))),
    );
  let last = -1;
  for (let at = 0; at < heard.length && at - last <= 3; at += 1)
    if (follows(at) || follows(at + 1)) last = at;
  const known = new Set(own);
  const isOwn = (word: string, at: number) =>
    known.has(word) || (at === heard.length - 1 && own.some((one) => one.startsWith(word)));
  const isHim = last >= 0;
  const unknown = heard.filter((word, at) => at > last && !isOwn(word, at));
  const isEnough =
    unknown.length > (isHim || hasHim ? 1 : 0) || unknown.some((word) => stops.has(word));
  return { isHim, words: isEnough ? text.slice(all[last + 1]!.index).trim() : "" };
};
