export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** `read`, one at a time for each key: asked again meanwhile, it's followed
 *  by one more, for what changed since it began. */
export const takingTurns = <T>(read: (key: string) => Promise<T>): ((key: string) => Promise<T>) => {
  const reading = new Map<string, { now: Promise<T>; next: Promise<T> | null }>();
  const turn = (key: string): Promise<T> => {
    const under = reading.get(key);
    if (under) return (under.next ??= under.now.then(() => turn(key)));
    const now = read(key).finally(() => reading.delete(key));
    reading.set(key, { now, next: null });
    return now;
  };
  return turn;
};
