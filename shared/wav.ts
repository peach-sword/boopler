export type PcmWav = {
  readonly sampleRate: number;
  readonly channels: number;
  readonly bitsPerSample: number;
  readonly samples: Int16Array;
};

export type WavResult =
  | { readonly ok: true; readonly wav: PcmWav }
  | { readonly ok: false; readonly error: string };

const fail = (error: string): WavResult => ({ ok: false, error });

const ascii = (view: DataView, offset: number) =>
  String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  );

export const parsePcmWav = (bytes: Uint8Array): WavResult => {
  if (bytes.byteLength < 44) return fail("too short for a WAV header");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (ascii(view, 0) !== "RIFF" || ascii(view, 8) !== "WAVE") return fail("not a RIFF/WAVE file");

  let offset = 12;
  let format: { channels: number; sampleRate: number; bitsPerSample: number } | undefined;
  while (offset + 8 <= bytes.byteLength) {
    const id = ascii(view, offset);
    const declared = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === "fmt ") {
      if (declared < 16 || body + 16 > bytes.byteLength) return fail("short fmt chunk");
      if (view.getUint16(body, true) !== 1) return fail("not integer PCM");
      format = {
        channels: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        bitsPerSample: view.getUint16(body + 14, true),
      };
      if (format.channels < 1 || format.sampleRate < 1) return fail("invalid audio format");
    } else if (id === "data") {
      if (!format) return fail("data chunk before fmt chunk");
      if (format.bitsPerSample !== 16) return fail("not 16-bit samples");
      const available = bytes.byteLength - body;
      const streamed = declared === 0 || declared >= 0x7fff_ffff;
      const length = streamed ? available : declared;
      if (length > available) return fail("data chunk longer than the file");
      const usable = length - (length % (2 * format.channels));
      const samples = new Int16Array(usable / 2);
      for (let index = 0; index < samples.length; index += 1) {
        samples[index] = view.getInt16(body + index * 2, true);
      }
      return { ok: true, wav: { ...format, samples } };
    }
    offset = body + declared + (declared % 2);
  }
  return fail("no data chunk");
};

export const encodePcmWav = ({
  sampleRate,
  channels,
  samples,
}: Omit<PcmWav, "bitsPerSample">): Uint8Array<ArrayBuffer> => {
  const dataBytes = samples.length * 2;
  const bytes = new Uint8Array(44 + dataBytes);
  const view = new DataView(bytes.buffer);
  const writeAscii = (offset: number, text: string) => {
    for (let index = 0; index < text.length; index += 1)
      view.setUint8(offset + index, text.charCodeAt(index));
  };
  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, dataBytes, true);
  for (let index = 0; index < samples.length; index += 1)
    view.setInt16(44 + index * 2, samples[index] ?? 0, true);
  return bytes;
};

export const durationMs = ({ sampleRate, channels, samples }: PcmWav) =>
  (samples.length / channels / sampleRate) * 1000;

export const toMono = ({ channels, samples }: PcmWav): Int16Array => {
  if (channels === 1) return samples;
  const mono = new Int16Array(Math.floor(samples.length / channels));
  for (let frame = 0; frame < mono.length; frame += 1) {
    let sum = 0;
    for (let channel = 0; channel < channels; channel += 1)
      sum += samples[frame * channels + channel] ?? 0;
    mono[frame] = Math.round(sum / channels);
  }
  return mono;
};

export const resampleLinear = (samples: Int16Array, from: number, to: number): Int16Array => {
  if (from === to) return samples;
  const length = Math.floor((samples.length * to) / from);
  const out = new Int16Array(length);
  for (let index = 0; index < length; index += 1) {
    const position = (index * from) / to;
    const left = Math.floor(position);
    const fraction = position - left;
    const a = samples[left] ?? 0;
    const b = samples[left + 1] ?? a;
    out[index] = Math.round(a + (b - a) * fraction);
  }
  return out;
};

export const rmsDbfs = (samples: Int16Array, start = 0, end = samples.length): number => {
  if (end <= start) return -Infinity;
  let sum = 0;
  for (let index = start; index < end; index += 1) {
    const value = (samples[index] ?? 0) / 32768;
    sum += value * value;
  }
  return 10 * Math.log10(sum / (end - start));
};
