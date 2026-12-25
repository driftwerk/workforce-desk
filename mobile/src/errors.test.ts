import { expect, it } from "vitest";
import { HubError } from "../../src/hub/client";
import { said } from "./errors";

it("says a refusal in the hub’s words, and never by a name the person can’t read", () => {
  expect(said(new HubError(409, "Your boss has too many messages waiting."))).toBe("Your boss has too many messages waiting.");
  for (const name of ["unavailable", "not_yours", "not_offered", "bad_day"]) expect(said(new HubError(500, name))).toMatch(/^[A-Z][^_]+\.$/);
  expect(said("The connection was lost.")).toBe("Your computer didn’t answer. Try again in a moment.");
});
