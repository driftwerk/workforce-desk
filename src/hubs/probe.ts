import type { HubAccount } from "../chat/types";
import { lacksLink, type Unlinked } from "./link";
import { whoAmI } from "./pairing";

/** Why a link that wouldn't open didn't: the route is missing, the hub
 *  takes this computer for nobody, or neither (try again). A socket can't say
 *  how its upgrade was refused, so the hub is asked over HTTP. */
export const probeLink = async (hub: HubAccount): Promise<Unlinked | null> => {
  const lacks = await lacksLink(hub);
  if (lacks !== false) return lacks ? "legacy" : null;
  return (await whoAmI(hub)).state === "nobody" ? "unlinked" : null;
};
