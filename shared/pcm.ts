import { butlerSampleRate, streamLimits } from "./v2-protocol.ts";

export { butlerSampleRate };
export const realtimeSampleRate = 24_000;
export const webrtcSampleRate = 48_000;

export const int16ToBytes = (samples: Int16Array): Uint8Array => {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < samples.length; index += 1)
    view.setInt16(index * 2, samples[index]!, true);
  return bytes;
};

export const bytesToInt16 = (bytes: Uint8Array): Int16Array => {
  if (bytes.byteLength % 2) throw new Error("partial PCM sample");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const samples = new Int16Array(bytes.byteLength / 2);
  for (let index = 0; index < samples.length; index += 1)
    samples[index] = view.getInt16(index * 2, true);
  return samples;
};

// The engines' audible floor: a frame with any sample at or above this magnitude, about
// -54 dBFS, carries sound rather than silence or a quiet pause.
export const audibleFloor = 64;

export const aboveAudibleFloor = (pcm16: Uint8Array) =>
  bytesToInt16(pcm16).some((sample) => Math.abs(sample) >= audibleFloor);

const clamp16 = (value: number) => Math.max(-32_768, Math.min(32_767, Math.round(value)));
const supportedRates = [butlerSampleRate, realtimeSampleRate, webrtcSampleRate];

// The symmetric windowed-sinc filter from the prototype uses a continuous sample
// position and retains its overlap between pushes. Flush once at the utterance end.
export const createPcmResampler = (fromRate: number, toRate: number) => {
  if (!supportedRates.includes(fromRate) || !supportedRates.includes(toRate))
    throw new Error("unsupported PCM sample rate");
  const cutoff = Math.min(1, toRate / fromRate) * 0.9;
  const radius = 24;
  let buffer = new Int16Array(0);
  let base = 0;
  let received = 0;
  let emitted = 0;
  let finished = false;

  const render = (flush: boolean) => {
    const target = Math.floor((received * toRate) / fromRate);
    const output: number[] = [];
    while (emitted < target) {
      const center = (emitted * fromRate) / toRate;
      if (!flush && center + radius >= received) break;
      let weighted = 0;
      let weightSum = 0;
      for (
        let tap = Math.max(0, Math.ceil(center - radius));
        tap <= Math.min(received - 1, Math.floor(center + radius));
        tap += 1
      ) {
        const distance = tap - center;
        const scaled = distance * cutoff;
        const sinc = scaled === 0 ? 1 : Math.sin(Math.PI * scaled) / (Math.PI * scaled);
        const weight = sinc * (0.5 + 0.5 * Math.cos((Math.PI * distance) / radius));
        weighted += buffer[tap - base]! * weight;
        weightSum += weight;
      }
      output.push(clamp16(weighted / weightSum));
      emitted += 1;
    }
    const keepFrom = Math.max(base, Math.floor((emitted * fromRate) / toRate) - radius);
    buffer = flush ? new Int16Array(0) : buffer.slice(keepFrom - base);
    base = keepFrom;
    return Int16Array.from(output);
  };

  return {
    push: (samples: Int16Array): Int16Array => {
      if (finished || samples.length > fromRate * 0.04) throw new Error("invalid PCM chunk");
      if (fromRate === toRate) return samples.slice();
      const joined = new Int16Array(buffer.length + samples.length);
      joined.set(buffer);
      joined.set(samples, buffer.length);
      buffer = joined;
      received += samples.length;
      return render(false);
    },
    flush: () => {
      if (finished) throw new Error("resampler already flushed");
      finished = true;
      return render(true);
    },
  };
};

// Feed bounded 16 kHz provider chunks and emit 20 ms frames. Pad the final partial
// frame with silence, then discard the chunker when the stage ends or is interrupted.
export const createPcmFrameChunker = () => {
  let tail = new Uint8Array(0);
  return {
    push: (pcm16: Uint8Array) => {
      if (pcm16.byteLength > streamLimits.maxFrameBytes || pcm16.byteLength % 2)
        throw new Error("invalid PCM chunk");
      const joined = new Uint8Array(tail.length + pcm16.length);
      joined.set(tail);
      joined.set(pcm16, tail.length);
      const frames: Uint8Array[] = [];
      let offset = 0;
      while (offset + streamLimits.frameBytes <= joined.length) {
        frames.push(joined.slice(offset, offset + streamLimits.frameBytes));
        offset += streamLimits.frameBytes;
      }
      tail = joined.slice(offset);
      return frames;
    },
    flush: () => {
      if (!tail.length) return [];
      const frame = new Uint8Array(streamLimits.frameBytes);
      frame.set(tail);
      tail = new Uint8Array(0);
      return [frame];
    },
  };
};
