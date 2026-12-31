import { writePrivateJson } from "../../shared/private-file.ts";

/** If the disk refuses, it may take it a moment later. */
const againMs = 10_000;

/**
 * Keeps a file as new as what the program has in its memory. Nobody waits for the disk, which can take seconds on a busy computer, and
 * many changes in a row become one write. `writePrivateJson` makes sure that a crash leaves either the old or the new file.
 */
export function createSavedFile(
  file: string,
  content: () => unknown,
  onProblem: (error: unknown) => void,
) {
  let writing: Promise<void> | undefined;
  let again: ReturnType<typeof setTimeout> | undefined;
  let isNewer = false;

  async function write() {
    while (isNewer) {
      isNewer = false;
      clearTimeout(again);
      try {
        await writePrivateJson(file, content());
      } catch (error) {
        onProblem(error);
        again = setTimeout(save, againMs);
        again.unref();
      }
    }
    writing = undefined;
  }

  function save() {
    isNewer = true;
    writing ??= write();
  }

  return {
    save,
    /** Resolves once everything is on the disk, or once that has failed. */
    done: () => writing ?? Promise.resolve(),
  };
}
