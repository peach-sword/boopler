// Where his new programs come from, and who has to have signed them. This is the only place for both.
export type Source = {
  // Without a path.
  readonly from: string;
  // Our public keys as PEM, RSA with 3,072 bits: the one that we use, and the spare one. The chip has room for three.
  readonly keys: readonly string[];
};

// Fixed update host; also baked into every Boopler, so it can't change after the first series.
// There's no key yet, so our software asks nobody and offers nothing.
export const ourSource: Source = { from: "https://updates.boopler.ai", keys: [] };
