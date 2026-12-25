/** Something of a place's, such as an agent or a session, under one key: a
 *  place is a computer by its id, which holds no slash. */
export const keyOf = (place: string, id: string): string => `${place}/${id}`;

export const partsOf = (key: string): { place: string; id: string } => {
  const at = key.indexOf("/");
  return { place: key.slice(0, at), id: key.slice(at + 1) };
};

/** `all` without what is of `place`. */
export const withoutPlace = <T>(all: Record<string, T>, place: string): Record<string, T> =>
  Object.fromEntries(Object.entries(all).filter(([key]) => partsOf(key).place !== place));
