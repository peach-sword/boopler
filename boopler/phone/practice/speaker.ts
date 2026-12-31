/** What people hear in the browser: the phone's little voice, and what he says to it. */
export function createSpeaker() {
  let context: AudioContext | undefined;

  function start(samples: Float32Array, rate: number) {
    if (!context) return;
    let sound = context.createBuffer(1, samples.length, rate);
    sound.copyToChannel(Float32Array.from(samples), 0);
    let source = context.createBufferSource();
    source.buffer = sound;
    source.connect(context.destination);
    source.start();
  }

  /** The two notes that he has for a success, and the ones for a failure. */
  const notes = { answer: [587, 880], failure: [330, 208] } as const;

  return {
    /** A browser only plays something once somebody has clicked. */
    wake() {
      context ??= new AudioContext();
      void context.resume();
    },
    async play(samples: Float32Array, rate: number) {
      start(samples, rate);
      await new Promise((resolve) => setTimeout(resolve, (samples.length / rate) * 1_000));
    },
    notes(kind: keyof typeof notes) {
      let rate = 48_000;
      let lengths = [0.17, 0.26];
      let samples = notes[kind].flatMap((hertz, n) => {
        let length = Math.round(lengths[n]! * rate);
        return Array.from({ length }, (_, at) => {
          let edge = Math.min(1, at / (0.04 * rate), (length - at) / (0.04 * rate));
          return 0.2 * edge * Math.sin((2 * Math.PI * hertz * at) / rate);
        });
      });
      start(Float32Array.from(samples), rate);
    },
  };
}
