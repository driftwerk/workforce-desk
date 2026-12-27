/** Reads one at a time per source. */
export type OneAtATime = (source: string, ask: string, read: () => Promise<void>) => Promise<void>;

/** One read at a time per source: asked again meanwhile, it waits for the
 *  read under way and reads once more, however often it was asked for the
 *  same `ask`. */
export const oneAtATime = (): OneAtATime => {
  const reading = new Map<string, Promise<void>>();
  const waiting = new Map<string, Promise<void>>();
  return (source, ask, read) => {
    const id = `${source} ${ask}`;
    const queued = waiting.get(id);
    if (queued) return queued;
    const start = () => {
      waiting.delete(id);
      return read();
    };
    const next = (reading.get(source) ?? Promise.resolve()).then(start, start);
    waiting.set(id, next);
    reading.set(source, next);
    void next.finally(() => reading.get(source) === next && reading.delete(source));
    return next;
  };
};
