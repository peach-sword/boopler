import { dirname } from "node:path";

import { llamaServerFor, llamaServerIn } from "../models/llama-server.ts";
import type { ModelFile, Models } from "../models/models.ts";
import type { EarSize } from "./place.ts";

// Everything that a computer has to download so that it can hear and speak for him, about 500 MB, and the better ears for a strong one. The
// README says why these.

type Part = Pick<ModelFile, "bytes" | "sha256">;
const from =
  (source: string, folder: string) =>
  (name: string, its: Part): ModelFile => ({
    ...its,
    url: `${source}/${name}`,
    path: `${folder}/${name}`,
  });

const pokka = from(
  "https://huggingface.co/bgub/pokka/resolve/1d01f1defb43f71f35869675f0dd00be3a366ed1/pokka-mini-q8",
  "pokka-mini-1.1",
);
const smartTurn = from(
  "https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/f766f81d3cfdf7737ac64aad813d91bbfd56bf93",
  "smart-turn-3.2",
);
const silero = from(
  "https://raw.githubusercontent.com/snakers4/silero-vad/63d4a2a7bfce8cd9bb39ed8fa0afcb5236d73e01/src/silero_vad/data",
  "silero-vad-6.3",
);

/** A recognizer has two files: one that listens, and one that writes. */
const recognizers = {
  small: {
    listens: from(
      "https://huggingface.co/syncrea/cohere-transcribe-2.0-nano-GGUF/resolve/a2231152eaedb3f9f286c2bc27ee544ba08d8deb",
      "cohere-transcribe-2.0-nano",
    )("mmproj-cohere-transcribe-2.0-nano-Q4_K_M.gguf", {
      bytes: 228_282_080,
      sha256: "821fcca037af81d070b76b7750d0e9758a4ae8ab5a81ac3dcb837084eecd67e3",
    }),
    writes: from(
      "https://huggingface.co/ggml-org/cohere-transcribe-2.0-nano-GGUF/resolve/b136349f147af4160b079e667e00601eda37a4a8",
      "cohere-transcribe-2.0-nano",
    )("cohere-transcribe-2.0-nano-Q4_K_M.gguf", {
      bytes: 54_379_904,
      sha256: "06cc8df4a3f2d942a55f90120b2091003933d8d79f5a5daa4e1b77edc3691161",
    }),
  },
  large: {
    listens: from(
      "https://huggingface.co/strangelab/Cohere-Transcribe-2.0-llama.cpp-GGUF-Q4/resolve/cf11facf6f5fc17fee4f6445ea92ae7d560a7d1d",
      "cohere-transcribe-2.0",
    )("mmproj-cohere-transcribe-2.0-Q4_K.gguf", {
      bytes: 1_118_844_288,
      sha256: "11ad9efb36a39ecde4a3ba43cd87c3cc777650c01bd0a38ee2320f978e7f3ec6",
    }),
    writes: from(
      "https://huggingface.co/ggml-org/cohere-transcribe-2.0-GGUF/resolve/b26fe47af11efd31155c56ae45299a56840fcfb8",
      "cohere-transcribe-2.0",
    )("cohere-transcribe-2.0-Q4_K_M.gguf", {
      bytes: 94_624_832,
      sha256: "e4a27022abd7320eca048ffdb2f927d84094e0dec74d54d82e332e33787e1908",
    }),
  },
} satisfies Record<EarSize, unknown>;
const voice = pokka("config.json", {
  bytes: 1_687,
  sha256: "315296e750449ce832c087687698a7d61ffd7b29407d9e45d9b91c1812931cdf",
});
/** Pokka also has files for other languages, and voices of its own. He sounds exactly the same without them. */
const restOfVoice = [
  pokka("model.safetensors", {
    bytes: 151_480_484,
    sha256: "67bc4bab4f51d418e4252bb4cdacfe4f68e52df6de38977519cc12731d7d869c",
  }),
  pokka("tokenizer-v5.json", {
    bytes: 961_201,
    sha256: "631b948cc618319785a833f1d210b2d4c4278e7a2690cc0d559578e771036b46",
  }),
  pokka("assets/en_us.json.gz", {
    bytes: 1_347_651,
    sha256: "321b89f9cb51f374bee52c06d29a12af8bace6319266568d37c61185163f99b0",
  }),
  pokka("assets/en_pos.bin.gz", {
    bytes: 1_217_674,
    sha256: "bc01b62dbef62ebc5620f0b43671598dd4b2543bba663fc7e4ff4c46a21f5327",
  }),
];
const isOver = smartTurn("smart-turn-v3.2-gpu.onnx", {
  bytes: 32_411_198,
  sha256: "ab8dc64b88713f90b571c15b714bd1330e6c883cad8763dacf65c9376dc539be",
});
const isSpeech = silero("silero_vad_16k.safetensors", {
  bytes: 1_239_740,
  sha256: "64cf7fecff23d5f1c4053940a94290b21959efae78b32b6e535f69758591797d",
});

/** Undefined on a computer for which there's no recognizer, such as an old Mac with an Intel processor. */
export const computerVoiceFiles = (server = llamaServerFor()): readonly ModelFile[] | undefined => {
  const { listens, writes } = recognizers.small;
  return server && [server, listens, writes, voice, ...restOfVoice, isOver, isSpeech];
};
/** What comes on top of that for the better ears. */
export const betterEarFiles: readonly ModelFile[] = Object.values(recognizers.large);

/** Where all of it is, once it's there. */
export const computerVoicePlaces = (models: Pick<Models, "at">, server: ModelFile) => {
  const placesOf = ({ listens, writes }: (typeof recognizers)[EarSize]) => ({
    model: models.at(writes),
    sound: models.at(listens),
  });
  return {
    server: llamaServerIn(models.at(server)),
    recognizer: { small: placesOf(recognizers.small), large: placesOf(recognizers.large) },
    voice: dirname(models.at(voice)),
    turns: models.at(isOver),
    detector: models.at(isSpeech),
  };
};
