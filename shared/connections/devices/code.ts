import wasm from "zxing-wasm/reader/zxing_reader.wasm" with { type: "file" };

// Most people never add a device, so this part only gets loaded with the first picture.
const load = async () => {
  const { prepareZXingModule, readBarcodes } = await import("zxing-wasm/reader");
  // By itself, it would get its own half from the internet.
  prepareZXingModule({ overrides: { wasmBinary: await Bun.file(wasm).arrayBuffer() } });
  return readBarcodes;
};
let loading: ReturnType<typeof load> | undefined;

/** The text of a QR code in a picture, which comes as base64. Nobody keeps the picture. */
export const readCode = async (picture: string): Promise<string | undefined> => {
  const read = await (loading ??= load());
  const [code] = await read(Buffer.from(picture, "base64"), {
    formats: ["QRCode"],
    tryHarder: true,
    maxNumberOfSymbols: 1,
  });
  return code?.text;
};
