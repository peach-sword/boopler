// The sound that proves to a new Boopler which computer he's connected to, and to the computer that he's in the room. It's all calculated, there's
// no recording. The page plays it, so this file imports nothing. The chip's half is chip/boop.c.
//
// People hear a little voice that goes up, for less than a fifth of a second. The fingerprint is in a faint sparkle at its start and in a second
// one right after it: 8 tones between 3 and 7 kHz, and each of them sits in one of 16 places next to each other.
const tones = 8;
const places = 16;
const lowestPlace = 98;
const placeHertz = 31.25;
const seconds = 0.3;
const secondSparkleAt = 0.2;
const voiceSeconds = 0.175;

// Of the sound for the same fingerprint. The computer picks one and tells nobody, and he says which one he has heard.
export const versions = 64;

// Where the 16 tones sit. The first 8 bytes of the fingerprint decide, and each version moves every tone to another place. The moves are lines in
// the field with 16 elements, so two versions share one tone at most.
export const placesOf = (fingerprint: Uint8Array, version: number) =>
  Array.from({ length: 2 * tones }, (_, tone) => {
    const byte = fingerprint[tone >> 1] ?? 0;
    const own = (tone % 2 === 0 ? byte >> 4 : byte) & 15;
    const twice = (tone << 1) ^ (tone & 8 ? 19 : 0);
    return own ^ (version & 15) ^ (version & 16 ? tone : 0) ^ (version & 32 ? twice : 0);
  });

// How much stronger the sparkle gets, in decibels. `loud` is what he said about the noise around him, and `time` counts from 0: if he hasn't
// heard the sound, the next one is stronger. In a quiet room people hardly hear the sparkle.
export const sparkleFor = (loud: number, time: number) =>
  Math.min(12, Math.max(0, ((loud - 48) * 5) / 8)) + 7 * time;

const factor = (decibels: number) => 10 ** (decibels / 20);
// From 0 to 1 without a corner at either end.
const soft = (value: number) => Math.sin((Math.PI / 2) * Math.max(0, Math.min(1, value))) ** 2;

// How somebody's voice goes up in a question: a slow start, then up, and a slow end.
const voiceHertz = (at: number) => {
  const way = Math.max(0, Math.min(1, (at - 0.06) / 0.11));
  return 392 * (494 / 392) ** (way * way * (3 - 2 * way));
};
// Lips that open and close.
const lips = (at: number) => soft(Math.min(at / 0.016, (voiceSeconds - at) / 0.022));

const addVoice = (samples: Float32Array, rate: number, level: number) => {
  let turns = 0;
  for (let index = 0; index < Math.round(voiceSeconds * rate); index += 1) {
    const at = index / rate;
    const open = lips(at);
    const wave = 2 * Math.PI * turns;
    samples[index]! +=
      level *
      (open * Math.sin(wave) +
        0.2 * open ** 2 * Math.sin(2 * wave) +
        0.05 * open ** 3 * Math.sin(3 * wave));
    turns += voiceHertz(at) / rate;
  }
};

const addSparkle = (
  samples: Float32Array,
  rate: number,
  from: number,
  sits: readonly number[],
  level: number,
) => {
  const length = 0.17;
  const first = Math.round(from * rate);
  for (const [tone, place] of sits.entries()) {
    const hertz = (lowestPlace + tone * places + place) * placeHertz;
    // All tones have the same energy, but high ones are gone sooner, as with everything that somebody taps.
    const ring = 0.058 * (lowestPlace / (lowestPlace + tone * places)) ** 0.6;
    const loud = (level / Math.sqrt(tones)) * Math.sqrt(0.26 / ring);
    // They begin at different points of their wave, so they never add up to a click.
    const begins = tone ** 2 / (2 * tones);
    for (
      let index = 0;
      index < Math.round(length * rate) && first + index < samples.length;
      index += 1
    ) {
      const at = index / rate;
      samples[first + index]! +=
        loud *
        soft(at / 0.007) *
        Math.exp(-at / ring) *
        soft((length - at) / 0.03) *
        Math.sin(2 * Math.PI * (begins + hertz * at));
    }
  }
};

// Ready for an AudioBuffer. With a stronger sparkle the voice speaks up as well, as people do, so the sparkle never stands alone. The third time in a
// loud room, that's more than a computer can play. Then all of it gets a little quieter, so it never rasps.
export const samplesOf = (fingerprint: Uint8Array, version: number, rate: number, sparkle = 0) => {
  const samples = new Float32Array(Math.round(seconds * rate));
  addVoice(samples, rate, 0.231 * factor(Math.min(5, sparkle / 3)));
  const sits = placesOf(fingerprint, version);
  const level = factor(sparkle - 34.5);
  addSparkle(samples, rate, 0, sits.slice(0, tones), level);
  addSparkle(samples, rate, secondSparkleAt, sits.slice(tones), level);
  const loudest = samples.reduce((most, value) => Math.max(most, Math.abs(value)), 0);
  return loudest > 0.95 ? samples.map((value) => (value * 0.95) / loudest) : samples;
};
