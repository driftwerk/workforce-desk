import type { HubAccount } from "../../src/chat/types";
import { nameOfHost } from "../../src/hubs/address";
import { computerOf, paired, useComputers } from "./computers";
import type { Computer, Workspace } from "./native";
import { workspaceOf, useWorkspaces } from "./workspaces";

/** Where agents are: one of the person's computers, or a workspace. */
export type Place = Computer | Workspace;

const NONE: Workspace[] = [];

export const isWorkspace = (place: Place): place is Workspace => "state" in place;

export const placeOf = (id: string): Place | undefined => computerOf(id) ?? workspaceOf(id);

/** Whether the person let it go, or it let this phone go. */
export const isLetGo = (id: string): boolean => {
  const [{ list }, { all }] = [useComputers.getState(), useWorkspaces.getState()];
  return !!list && !!all && ![...paired(list), ...all.hubs].some((place) => place.id === id);
};

export const isReached = (place: Place): boolean => (isWorkspace(place) ? place.state === "connected" : place.link === "online");

const every = (computers: Computer[] | null, workspaces: Workspace[] = NONE): Place[] => [...paired(computers), ...workspaces];

/** Every place now, the computers first. */
export const placesNow = (): Place[] => every(useComputers.getState().list, useWorkspaces.getState().all?.hubs);

/** Every place whose agents the person can see, the computers first. */
export const usePlaces = (): Place[] => {
  const computers = useComputers((s) => s.list);
  return every(computers, useWorkspaces((s) => s.all?.hubs));
};

/** A workspace as the person knows it: its name, else what its address says. */
export const workspaceName = ({ name, address }: Pick<Workspace, "name" | "address">): string => name ?? nameOfHost(address);

export const nameOf = (place: Place): string => (isWorkspace(place) ? workspaceName(place) : place.name);

/** What tells `place` from the other `places`: its name, with a workspace's
 *  address where another goes by the same. */
export const nameAmong = (place: Place, places: readonly Place[]): string => {
  const name = nameOf(place);
  const isShared = places.some((p) => p.id !== place.id && nameOf(p) === name);
  return isShared && isWorkspace(place) ? `${name} · ${new URL(place.address).host}` : name;
};

export const useNameOf = (place: Place): string => nameAmong(place, usePlaces());

/** `place` as Desk's own modules name a hub. Its address is never dialled:
 *  the native side goes by the id. */
export const hubOf = (place: Place): HubAccount => ({
  id: place.id,
  label: nameOf(place),
  url: "https://computer.invalid",
  local: false,
  revision: "",
});
