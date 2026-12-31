import { run } from "remix/component";
import {
  detectMultipleImportMapSupport,
  importModule,
  preloadShim,
} from "remix/multiple-import-maps-polyfill";

// A reload brings all of the code. Remix would only exchange the HTML, and while somebody changes the code, the old one would stay.
window.navigation?.addEventListener("navigate", (event) => {
  if (event.navigationType === "reload") event.stopImmediatePropagation();
});

// Makes the window work. It's there before that already, as HTML from the program.
run({
  async loadModule(url, name) {
    let module = await importModule(url);
    let Component = module[name];
    if (typeof Component !== "function") throw new Error(`Unknown component: ${url}#${name}`);
    return Component;
  },
  async processClientEntryPreloads(preloads) {
    if (await detectMultipleImportMapSupport()) return preloads;
    preloadShim(preloads);
    return [];
  },
});
