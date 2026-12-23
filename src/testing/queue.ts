import { fireEvent } from "@testing-library/react";

// What's queued for an agent shows as "N queued" on the chat's activity
// line, and opens over the chat from there.

/** Opens what's queued, where it isn't open already. */
export const showQueue = (): void => {
  const opener = document.querySelector<HTMLElement>(".activity-queued-btn[aria-expanded='false']");
  if (opener) fireEvent.click(opener);
};

/** The words of each message queued, opened to read them. */
export const queued = (): (string | null)[] => {
  showQueue();
  return [...document.querySelectorAll(".queued-text")].map((e) => e.textContent);
};
