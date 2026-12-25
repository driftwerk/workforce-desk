import { create } from "zustand";
import { checkWorkspace, connectWorkspace, followWorkspaces, stopConnecting, type Connecting, type ConnectingStep, type Workspace, type Workspaces } from "./native";
import { back, push, useNav } from "./nav";

interface Known {
  /** None until the native side has said which there are. */
  all: Workspaces | null;
  /** Whether it said that it can't read them yet. The app opens without
   *  them: what it has of the computers doesn't wait for them. */
  locked: boolean;
}

export const useWorkspaces = create<Known>(() => ({ all: null, locked: false }));

const joining = (joining: Connecting | null): void => useWorkspaces.setState(({ all }) => ({ all: all && { ...all, joining } }));

/** Follows the workspaces. One that was being connected as the app closed is
 *  gone on with, on its own screen. */
export const listenToWorkspaces = (): Promise<void> =>
  followWorkspaces((all) => {
    const isFirst = useWorkspaces.getState().all === null;
    useWorkspaces.setState({ all, locked: all === null });
    if (isFirst && all?.joining && useNav.getState().over.at(-1)?.page !== "workspace") push({ page: "workspace" });
  });

export const connect = (address: string, phone: string): void => {
  const goes = (step: ConnectingStep) => joining({ hub: null, address, name: null, step });
  goes({ type: "asking" });
  connectWorkspace(address, phone).catch((e: unknown) => {
    console.warn("a workspace couldn’t be asked:", e);
    goes({ type: "ended", why: "failed" });
  });
};

export const stop = (): void => {
  joining(null);
  stopConnecting().catch((e: unknown) => console.warn("connecting wasn’t stopped:", e));
};

export const leaveConnecting = (): void => {
  stop();
  back();
};

/** Has workspace `id` say where it stands: `quietly`, without showing that
 *  it's asked. */
export const askWhereItStands = (id: string, quietly = false): void =>
  void checkWorkspace(id, quietly).catch((e: unknown) => console.warn("a workspace couldn’t be asked where it stands:", e));

export const workspaceOf = (id: string): Workspace | undefined => useWorkspaces.getState().all?.hubs.find((w) => w.id === id);
