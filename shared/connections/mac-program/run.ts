import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

/** Whether the Mac lets one of our programs at what it's for. */
export type Access = "full" | "not-asked" | "refused";
/** How to start one of them. */
export type Program = readonly string[];

/** Such as `Boopler Calendar.app/Contents/MacOS/Boopler Calendar`. */
export const insideApp = (name: string) => `${name}.app/Contents/MacOS/${name}`;

/** Where one of the programs is: beside the software, or built from this checkout. There's none on Linux. */
export const findProgram = (name: string, folder: string): Program | undefined => {
  if (process.platform !== "darwin") return undefined;
  const program = [dirname(process.execPath), join(folder, "build")]
    .map((place) => join(place, insideApp(name)))
    .find((one) => existsSync(one));
  return program === undefined ? undefined : [program];
};

const longestMs = 20_000;

/** Starts the program anew for each request. */
export const openProgram = <Answer extends { readonly access?: Access }>(program: Program) => {
  // Whether it answered the last time.
  let isThere = true;
  return {
    isThere: () => isThere,
    start: async (
      request: { readonly do: string } & Readonly<Record<string, unknown>>,
      signal?: AbortSignal,
    ) => {
      // Somebody may take their time to answer the Mac, so only that has no limit.
      const limits = [
        ...(signal ? [signal] : []),
        ...(request.do === "ask" ? [] : [AbortSignal.timeout(longestMs)]),
      ];
      try {
        const child = Bun.spawn([...program], {
          stdin: new Blob([JSON.stringify(request)]),
          stdout: "pipe",
          stderr: "ignore",
          signal: AbortSignal.any(limits),
        });
        const said = await new Response(child.stdout).text();
        // In the simulator, Apple writes a line of its own before or after it.
        const line = said.split("\n").findLast((one) => one.startsWith("{"));
        const answer = JSON.parse(line ?? "") as Answer;
        isThere = true;
        return answer;
      } catch (error) {
        signal?.throwIfAborted();
        isThere = false;
        throw error;
      }
    },
  };
};
