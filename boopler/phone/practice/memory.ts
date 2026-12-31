import type { PartName } from "../../../shared/alone/handover.ts";
import type { News, Part } from "../../../shared/alone/take.ts";
import type { HisMemory } from "./new-one.ts";

/** What the one on the screen keeps, until the page is closed. */
export function createMemory(): HisMemory {
  let parts = new Map<PartName, Part>();
  let wifi: News["wifi"];
  return {
    store: {
      fingerprints: () => new Map([...parts].map(([part, { fingerprint }]) => [part, fingerprint])),
      package: () => parts.get("package")?.content,
      async keep(news) {
        for (let part of news.forgets) parts.delete(part);
        for (let [part, one] of news.parts) parts.set(part, one);
        wifi = news.wifi ?? wifi;
        return true;
      },
    },
    wifi: () => wifi,
    home: () => parts.get("key"),
    forget() {
      parts.clear();
      wifi = undefined;
    },
  };
}
