/** Takes everything from `source` as soon as it's there, and not only once somebody asks for it. */
export const aheadOfTime = <T>(source: AsyncIterable<T>): AsyncIterable<T> => {
  const ready: T[] = [];
  let isOver = false;
  let failure: { readonly error: unknown } | undefined;
  let wake = Promise.withResolvers<void>();
  const tell = () => {
    wake.resolve();
    wake = Promise.withResolvers<void>();
  };
  void (async () => {
    try {
      for await (const item of source) {
        ready.push(item);
        tell();
      }
    } catch (error) {
      failure = { error };
    }
    isOver = true;
    tell();
  })();
  return {
    async *[Symbol.asyncIterator]() {
      for (;;) {
        if (ready.length) yield ready.shift()!;
        else if (failure) throw failure.error;
        else if (isOver) return;
        else await wake.promise;
      }
    },
  };
};
