import type { HubAccount } from "../chat/types";
import { pairedHub } from "../hub/net";
import { LINK_PATH, type Unlinked } from "./link";
import { whoAmI } from "./pairing";

/** Why a link that wouldn't open didn't: the route is missing, the hub
 *  takes this computer for nobody, or neither (try again). A socket can't say
 *  how its upgrade was refused, so the hub is asked over HTTP. */
export const probeLink = async (hub: HubAccount): Promise<Unlinked | null> => {
  try {
    const res = await pairedHub(hub).fetch("GET", LINK_PATH);
    const page = res.ok && !(res.headers.get("content-type") ?? "").includes("json");
    if (res.status === 404 || page) return "legacy";
  } catch {
    return null;
  }
  return (await whoAmI(hub)).state === "nobody" ? "unlinked" : null;
};
