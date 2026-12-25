import { useNameOf, isWorkspace, workspaceName, type Place } from "./places";
import { checkWorkspace, type Workspace, type WorkspaceState } from "./native";
import { push } from "./nav";
import { usePhoneName } from "./phone";
import { Button, ComputerLine, TroubleCard } from "./ui";
import { WORKSPACE_STATES, workspaceTrouble } from "./words";
import { connect } from "./workspaces";

/** Connects a workspace that no longer lets this phone in once more. */
export function ConnectAgain({ workspace, main = false }: { workspace: Workspace; main?: boolean }) {
  const phone = usePhoneName();
  const again = () => {
    connect(workspace.address, phone!);
    push({ page: "workspace" });
  };
  return (
    <Button kind={main ? "main" : "plain"} disabled={phone === null} onPress={again}>
      Connect again
    </Button>
  );
}

export const askWhereItStands = (id: string): void =>
  void checkWorkspace(id).catch((e: unknown) => console.warn("a workspace couldn’t be asked where it stands:", e));

/** Where a place stands, above what is its. */
export const PlaceLine = ({ place }: { place: Place }) => (isWorkspace(place) ? <WorkspaceLine workspace={place} /> : <ComputerLine computer={place} />);

function WorkspaceLine({ workspace }: { workspace: Workspace }) {
  const name = useNameOf(workspace);
  return (
    <div className="computer-line">
      <h2>{name}</h2>
      <span data-link={workspace.state === "connected" ? "online" : undefined}>{WORKSPACE_STATES[workspace.state]}</span>
    </div>
  );
}

const TITLES: Partial<Record<WorkspaceState, (name: string) => string>> = {
  signedOut: (name) => `${name} signed this phone out`,
  unreachable: (name) => `Can’t reach ${name}`,
  unwell: (name) => `${name} isn’t working just now`,
};

/** Why a place can't be reached, and what the person can do. */
export const PlaceTrouble = ({ place }: { place: Place }) => (isWorkspace(place) ? <WorkspaceTrouble workspace={place} /> : <TroubleCard computer={place} strip />);

function WorkspaceTrouble({ workspace }: { workspace: Workspace }) {
  const trouble = workspaceTrouble(workspace.state);
  if (!trouble) return null;
  if (workspace.state === "offline")
    return (
      <p className="strip" role="status">
        {trouble}
      </p>
    );
  return (
    <section className="card trouble" role="status">
      <div>
        <h3>{TITLES[workspace.state]?.(workspaceName(workspace))}</h3>
        <p className="muted">{trouble}</p>
      </div>
      {workspace.state === "signedOut" ? <ConnectAgain workspace={workspace} /> : <Button onPress={() => askWhereItStands(workspace.id)}>Try again</Button>}
    </section>
  );
}
