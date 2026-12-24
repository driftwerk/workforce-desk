/** Keeps the page clear of the keyboard, which covers it without making it
 *  any smaller; until the returned function is called. */
export const followKeyboard = (): (() => void) => {
  const view = window.visualViewport;
  if (!view) return () => undefined;
  const root = document.documentElement;
  const fit = () => {
    const covered = Math.max(0, Math.round(window.innerHeight - view.height * view.scale));
    root.style.setProperty("--keyboard", `${covered}px`);
    root.toggleAttribute("data-keyboard", covered > 0);
    if (covered > 0) window.scrollTo(0, 0);
  };
  fit();
  const moves = ["resize", "scroll"];
  moves.forEach((move) => view.addEventListener(move, fit));
  return () => moves.forEach((move) => view.removeEventListener(move, fit));
};
