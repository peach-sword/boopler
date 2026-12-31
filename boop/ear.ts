import { placesOf, versions } from "./sound.ts";

// Finds out what's in a sound, for whoever plays him without a microphone: he gets it as it was played, from its first moment on. The real one
// listens into a room, and does that with chip/boop.c.
const tones = 8;
const places = 16;
const lowestPlace = 98;
const placeHertz = 31.25;
const secondSparkleAt = 0.2;
// Twice as long as it has to be for telling two places apart.
const seconds = 2 / placeHertz;

const strengthOf = (samples: Float32Array, rate: number, from: number, hertz: number) => {
  let [cosine, sine] = [0, 0];
  for (let index = 0; index < seconds * rate; index += 1) {
    const turn = (2 * Math.PI * hertz * index) / rate;
    const sample = samples[from + index] ?? 0;
    cosine += sample * Math.cos(turn);
    sine += sample * Math.sin(turn);
  }
  return cosine ** 2 + sine ** 2;
};

// Where each of the 16 tones sits. Undefined for one that isn't clearly in one place.
const listen = (samples: Float32Array, rate: number) =>
  [0, secondSparkleAt].flatMap((at) =>
    [...Array(tones).keys()].map((tone) => {
      const strengths = [...Array(places).keys()].map((place) =>
        strengthOf(
          samples,
          rate,
          Math.round(at * rate),
          (lowestPlace + tone * places + place) * placeHertz,
        ),
      );
      const [first = 0, second = 0] = strengths.toSorted((a, b) => b - a);
      return first > 1e-6 && first > 4 * second ? strengths.indexOf(first) : undefined;
    }),
  );

// Which version of his own sound it is, or that it's a sound for somebody else.
export const hear = (
  samples: Float32Array,
  rate: number,
  fingerprint: Uint8Array,
): { readonly version: number } | "strange" | "nothing" => {
  const heard = listen(samples, rate);
  const isLikeOurs = heard.filter((place) => place !== undefined).length >= 12;
  if (!isLikeOurs) return "nothing";
  const version = [...Array(versions).keys()].find(
    (each) => placesOf(fingerprint, each).filter((place, at) => place === heard[at]).length >= 12,
  );
  return version === undefined ? "strange" : { version };
};
