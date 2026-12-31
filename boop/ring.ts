// What a new Boopler shows on his ring. Both come from the fingerprint, from bytes that the sound doesn't use, and neither is a secret. The page
// shows pictures of it, so this file imports nothing. The chip's half is chip/ring.c.

// How much of his ring he lights up once he has heard the sound, from 1 to 4 quarters. The page shows all four and asks which one looks like him.
// It must not say which one is right.
export const litQuartersOf = (fingerprint: Uint8Array) => 1 + ((fingerprint[29] ?? 0) & 3);

export type Picture = { readonly quarters: number; readonly isWhite: boolean };

// The way without a sound: his ring shows these five one after the other, again and again. The page shows all eight that there are, and people click
// on what they see on him.
export const picturesOf = (fingerprint: Uint8Array): readonly Picture[] =>
  Array.from(fingerprint.subarray(24, 29), (byte) => ({
    quarters: 1 + (byte & 3),
    isWhite: (byte & 4) !== 0,
  }));
