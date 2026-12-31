// Tells whether there's speech in the sound, 31 times a second. It's Silero VAD 6.3 (MIT, https://github.com/snakers4/silero-vad),
// written out here because it's so small: a quarter of a million numbers, and well below a millisecond for each step. So noticing speech
// needs no other program. The weights are in `silero_vad_16k.safetensors` of its release.

/** So many samples at 16 kHz make one step, 32 ms. */
export const stepSamples = 512;
const contextSamples = 64;
const padSamples = 64;
const fftSize = 256;
const hop = 128;
const bins = fftSize / 2 + 1;
const units = 128;

export type SpeechDetectorWeights = Readonly<Record<string, Float32Array>>;

const shapes: Readonly<Record<string, number>> = {
  "stft_conv.weight": 2 * bins * fftSize,
  "conv1.weight": 128 * bins * 3,
  "conv1.bias": 128,
  "conv2.weight": 64 * 128 * 3,
  "conv2.bias": 64,
  "conv3.weight": 64 * 64 * 3,
  "conv3.bias": 64,
  "conv4.weight": 128 * 64 * 3,
  "conv4.bias": 128,
  "lstm_cell.weight_ih": 4 * units * units,
  "lstm_cell.weight_hh": 4 * units * units,
  "lstm_cell.bias_ih": 4 * units,
  "lstm_cell.bias_hh": 4 * units,
  "final_conv.weight": units,
  "final_conv.bias": 1,
};

/** The format is a length, a list of what's where, and then the numbers. */
export const readWeights = (file: ArrayBuffer): SpeechDetectorWeights => {
  const length = Number(new DataView(file).getBigUint64(0, true));
  const list = JSON.parse(new TextDecoder().decode(new Uint8Array(file, 8, length))) as Record<
    string,
    { readonly dtype?: string; readonly data_offsets?: readonly [number, number] }
  >;
  return Object.fromEntries(
    Object.entries(shapes).map(([name, size]) => {
      const { data_offsets: [from, to] = [0, 0], dtype } = list[name] ?? {};
      if (dtype !== "F32" || to - from !== size * 4) throw new Error(`${name} doesn't fit`);
      return [name, new Float32Array(file.slice(8 + length + from, 8 + length + to))];
    }),
  );
};

const relu = (value: number) => (value > 0 ? value : 0);
const sigmoid = (value: number) => 1 / (1 + Math.exp(-value));

/** One convolution over a few steps in time, with a kernel of three and a step of silence on both sides. */
const convolve = (
  from: Float32Array,
  steps: number,
  inputs: number,
  weight: Float32Array,
  bias: Float32Array,
  stride: number,
) => {
  const outputs = bias.length;
  const results = Math.floor((steps - 1) / stride) + 1;
  const to = new Float32Array(outputs * results);
  for (let step = 0; step < results; step += 1)
    for (let output = 0; output < outputs; output += 1) {
      let sum = bias[output]!;
      for (let tap = 0; tap < 3; tap += 1) {
        const at = step * stride + tap - 1;
        if (at < 0 || at >= steps) continue;
        let index = output * inputs * 3 + tap;
        let source = at * inputs;
        for (let input = 0; input < inputs; input += 1) {
          sum += weight[index]! * from[source]!;
          index += 3;
          source += 1;
        }
      }
      to[step * outputs + output] = relu(sum);
    }
  return { to, steps: results };
};

export const createSpeechDetector = (weights: SpeechDetectorWeights) => {
  const w = (name: string) => weights[name]!;
  const [stft, inputWeights, stateWeights] = [
    w("stft_conv.weight"),
    w("lstm_cell.weight_ih"),
    w("lstm_cell.weight_hh"),
  ];
  const [inputBias, stateBias] = [w("lstm_cell.bias_ih"), w("lstm_cell.bias_hh")];
  const [lastWeights, [lastBias]] = [w("final_conv.weight"), w("final_conv.bias")];
  const sound = new Float32Array(contextSamples + stepSamples + padSamples);
  const frames = (sound.length - fftSize) / hop + 1;
  let state = new Float32Array(units);
  let cell = new Float32Array(units);

  return {
    /** From 0 to 1, for 512 samples between -1 and 1. */
    step: (samples: Float32Array): number => {
      // The end of the last step comes first, and the end of this one is mirrored.
      sound.copyWithin(0, stepSamples, stepSamples + contextSamples);
      sound.set(samples, contextSamples);
      const end = contextSamples + stepSamples;
      for (let at = 0; at < padSamples; at += 1) sound[end + at] = sound[end - 2 - at]!;

      const loud = new Float32Array(frames * bins);
      for (let frame = 0; frame < frames; frame += 1)
        for (let bin = 0; bin < bins; bin += 1) {
          let real = 0;
          let imaginary = 0;
          const from = bin * fftSize;
          const other = (bin + bins) * fftSize;
          for (let at = 0; at < fftSize; at += 1) {
            const sample = sound[frame * hop + at]!;
            real += stft[from + at]! * sample;
            imaginary += stft[other + at]! * sample;
          }
          loud[frame * bins + bin] = Math.sqrt(real * real + imaginary * imaginary);
        }
      const first = convolve(loud, frames, bins, w("conv1.weight"), w("conv1.bias"), 1);
      const second = convolve(first.to, first.steps, 128, w("conv2.weight"), w("conv2.bias"), 2);
      const third = convolve(second.to, second.steps, 64, w("conv3.weight"), w("conv3.bias"), 2);
      const { to: input } = convolve(
        third.to,
        third.steps,
        64,
        w("conv4.weight"),
        w("conv4.bias"),
        1,
      );

      const gates = new Float32Array(4 * units);
      for (let gate = 0; gate < gates.length; gate += 1) {
        let sum = inputBias[gate]! + stateBias[gate]!;
        const row = gate * units;
        for (let at = 0; at < units; at += 1)
          sum += inputWeights[row + at]! * input[at]! + stateWeights[row + at]! * state[at]!;
        gates[gate] = sum;
      }
      const nextState = new Float32Array(units);
      const nextCell = new Float32Array(units);
      let last = lastBias!;
      for (let at = 0; at < units; at += 1) {
        const keeps = sigmoid(gates[units + at]!);
        const takes = sigmoid(gates[at]!) * Math.tanh(gates[2 * units + at]!);
        nextCell[at] = keeps * cell[at]! + takes;
        nextState[at] = sigmoid(gates[3 * units + at]!) * Math.tanh(nextCell[at]!);
        last += lastWeights[at]! * relu(nextState[at]!);
      }
      state = nextState;
      cell = nextCell;
      return sigmoid(last);
    },
    /** Somebody new begins. */
    reset: () => {
      state = new Float32Array(units);
      cell = new Float32Array(units);
      sound.fill(0);
    },
  };
};

export type SpeechDetector = ReturnType<typeof createSpeechDetector>;
