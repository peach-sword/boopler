import { resolve } from "node:path";

import { createAssetServer } from "remix/assets";

const isDevelopment = process.env.NODE_ENV === "development";

/**
 * Only files in a `public/` folder below `app/` can reach the browser, the lists of what the page shows, and the pictures of the rooms.
 * The package has them ready, see `build.ts`.
 */
export const assets = createAssetServer({
  basePath: "/assets",
  rootDir: resolve(import.meta.dirname, ".."),
  mounts: { app: "app", npm: "node_modules", rooms: "../shared/rooms/pictures" },
  allowFiles: [
    "app/routes.ts",
    "app/state.ts",
    "app/locales/*.ts",
    "app/**/public/**",
    "../shared/rooms/pictures/*",
  ],
  allowPackages: ["remix"],
  files: { extensions: [".avif", ".woff2", ".svg", ".mp3"] },
  minify: !isDevelopment,
  fingerprint: !isDevelopment,
  watch: isDevelopment,
});
