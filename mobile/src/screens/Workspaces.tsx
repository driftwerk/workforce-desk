import { useState, type FormEvent } from "react";
import { normaliseHubUrl } from "../../../src/hubs/address";
import { Icon } from "../icons";
import { checkWorkspace, disconnectWorkspace, openApproval, openKeys, renameWorkspace, untoldSeen, type Connecting, type Workspace } from "../native";
import { push } from "../nav";
import { usePhoneName } from "../phone";
import { Button, Connected, Ended, IconButton, NameField, Problem, Sheet, useStepRead } from "../ui";
import { CHATS_LATER, CONNECTING_ENDS, personWords, WORKSPACE_STATES, workspaceName, workspaceTrouble } from "../words";
import { connect, leaveConnecting, stop, useWorkspaces } from "../workspaces";
import { NamePhone } from "./Pair";

const NOT_KEPT = "This phone couldn’t do that just now. Unlock it, then try again.";

const NOT_A_NAME = "This phone can’t show that name. Try another.";

const problemWith = (e: unknown): string => {
  console.warn("a workspace wasn’t changed:", e);
  return NOT_KEPT;
};

/** The workspaces this phone is connected to, and connecting another. */
export function WorkspaceList() {
  const { all, locked } = useWorkspaces();
  const [open, setOpen] = useState<string | null>(null);
  const hubs = all?.hubs ?? [];
  const chosen = hubs.find((w) => w.id === open);
  if (locked)
    return (
      <section className="group">
        <h2 className="heading">Workspaces</h2>
        <section className="card trouble" role="status">
          <p className="muted">Your workspaces can’t be read yet. Nothing is lost.</p>
          <Button onPress={() => void openKeys().catch((e: unknown) => console.warn("the keys couldn’t be read:", e))}>Try again</Button>
        </section>
      </section>
    );
  return (
    <section className="group">
      <h2 className="heading">Workspaces</h2>
      {all?.untold.map((gone) => (
        <section key={gone.address} className="card trouble" role="status">
          <div>
            <h3>{workspaceName(gone)} may still list this phone</h3>
            <p className="muted">It’s disconnected here, but the workspace couldn’t be told. An admin can remove it there: Pairing, then Devices.</p>
          </div>
          <Button onPress={() => void untoldSeen(gone.address).catch((e: unknown) => console.warn("a notice wasn’t put away:", e))}>OK</Button>
        </section>
      ))}
      {hubs.length > 0 && (
        <ul className="card rows">
          {hubs.map((w) => (
            <li key={w.id}>
              <button type="button" className="row" onClick={() => setOpen(w.id)}>
                <Icon name="workspace" />
                <span className="row-words">
                  <b>{workspaceName(w)}</b>
                  {w.state !== "connected" && <span className="muted">{WORKSPACE_STATES[w.state]}</span>}
                </span>
                {w.state === "connected" && (
                  <span className="tag" data-tone="done">
                    {WORKSPACE_STATES.connected}
                  </span>
                )}
                <Icon name="next" size={18} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <Button onPress={() => push({ page: "workspace" })}>{hubs.length > 0 ? "Connect another workspace" : "Connect a workspace"}</Button>
      {chosen && <WorkspaceSheet key={chosen.id} workspace={chosen} onClose={() => setOpen(null)} />}
    </section>
  );
}

function WorkspaceSheet({ workspace, onClose }: { workspace: Workspace; onClose: () => void }) {
  const { id, address, state } = workspace;
  const name = workspaceName(workspace);
  const phone = usePhoneName();
  const [leaving, setLeaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** Closes this once `call` comes to nothing the person has to know of. */
  const done = async (call: Promise<string | null>) => {
    setBusy(true);
    const problem = await call.catch(problemWith);
    setBusy(false);
    setProblem(problem);
    if (problem === null) onClose();
  };
  if (leaving)
    return (
      <Sheet title={`Disconnect ${name}?`} onClose={onClose}>
        <p>It’s told to forget this phone, and everything from it is deleted here. You can connect it again.</p>
        <Problem>{problem}</Problem>
        <Button kind="danger" busy={busy} onPress={() => void done(disconnectWorkspace(id).then(() => null))}>
          {busy ? "Disconnecting…" : "Disconnect"}
        </Button>
        <Button disabled={busy} onPress={onClose}>
          Keep it
        </Button>
      </Sheet>
    );
  const trouble = workspaceTrouble(state);
  return (
    <Sheet title={name} onClose={onClose}>
      <p className="address">{address}</p>
      <p role="status">{state === "checking" ? WORKSPACE_STATES.checking : (trouble ?? `${personWords(workspace)} ${CHATS_LATER}`)}</p>
      {state === "signedOut" && (
        <Button
          kind="main"
          disabled={phone === null}
          onPress={() => {
            connect(address, phone!);
            push({ page: "workspace" });
          }}
        >
          Connect again
        </Button>
      )}
      {(state === "unreachable" || state === "unwell") && <Button onPress={() => void checkWorkspace(id)}>Try again</Button>}
      <Problem>{problem}</Problem>
      <NameField name={name} onSave={(words) => void done(renameWorkspace(id, words).then((fits) => (fits ? null : NOT_A_NAME)))} />
      <Button kind="danger" onPress={() => setLeaving(true)}>
        Disconnect
      </Button>
      <Button onPress={onClose}>Close</Button>
    </Sheet>
  );
}

/** Connecting a workspace: its address, letting this phone in on its page,
 *  and connected. */
export function ConnectWorkspace() {
  const joining = useWorkspaces((s) => s.all?.joining ?? null);
  const phone = usePhoneName();
  const [address, setAddress] = useState(joining?.address ?? "");
  useStepRead(joining?.step.type ?? "address");
  if (!joining) return <Address address={address} phone={phone} onChange={setAddress} />;
  const { step } = joining;
  if (step.type === "connected") return <Joined joining={joining} />;
  if (step.type !== "ended") return <Waiting joining={joining} />;
  const { title, text, again } = CONNECTING_ENDS[step.why];
  const change = () => {
    setAddress(joining.address);
    stop();
  };
  return (
    <Ended title={title} text={text} onBack={leaveConnecting}>
      {again && (
        <Button kind="main" disabled={phone === null} onPress={() => connect(joining.address, phone!)}>
          Try again
        </Button>
      )}
      <Button kind={again ? "plain" : "main"} onPress={change}>
        Change the address
      </Button>
    </Ended>
  );
}

function Address({ address, phone, onChange }: { address: string; phone: string | null; onChange: (address: string) => void }) {
  const [problem, setProblem] = useState<string | null>(null);
  const [naming, setNaming] = useState(false);
  const ready = !!address.trim() && phone !== null;
  const ask = () => {
    if (!ready) return;
    try {
      connect(normaliseHubUrl(address), phone);
    } catch (e) {
      setProblem((e as Error).message);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    ask();
  };
  return (
    <main className="screen plain">
      <IconButton icon="back" label="Back" onPress={leaveConnecting} />
      <h1>Connect a workspace</h1>
      <p className="muted lead">Type the address your team opens it at. You’ll sign in there and let this phone in.</p>
      <form onSubmit={submit}>
        <label className="field">
          Workspace address
          <input
            value={address}
            inputMode="url"
            enterKeyHint="go"
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            placeholder="hub.example.com"
            onChange={(e) => {
              onChange(e.target.value);
              setProblem(null);
            }}
          />
        </label>
      </form>
      <Problem>{problem}</Problem>
      <Button kind="main" disabled={!ready} onPress={ask}>
        Connect
      </Button>
      <div className="bottom" />
      {phone !== null && <Button onPress={() => setNaming(true)}>This phone is “{phone}”. Change its name</Button>}
      {naming && phone !== null && <NamePhone name={phone} shownOn="in the workspace" onClose={() => setNaming(false)} />}
    </main>
  );
}

function Waiting({ joining }: { joining: Connecting }) {
  const { step } = joining;
  const name = workspaceName(joining);
  const [problem, setProblem] = useState<string | null>(null);
  const open = () =>
    openApproval().then(
      () => setProblem(null),
      (e: unknown) => {
        console.warn("the page couldn’t be opened:", e);
        setProblem("The page couldn’t be opened. Try again.");
      },
    );
  return (
    <main className="screen plain">
      <IconButton icon="back" label="Back" onPress={leaveConnecting} />
      <div className="between" aria-hidden="true">
        <Icon name="phone" size={40} />
        <span />
        <Icon name="workspace" size={40} />
      </div>
      {step.type === "waiting" ? (
        <>
          <h1>Let this phone in to {name}</h1>
          <p className="muted lead">Open its page and sign in. Check that it shows this code, then allow it and come back here.</p>
          <ul className="three-words">
            <li>{step.code}</li>
          </ul>
          <p className="waiting" role="status">
            {step.reached ? "Waiting for you to allow it…" : `Can’t reach ${name} right now. This phone keeps trying.`}
          </p>
          <div className="bottom" />
          <Problem>{problem}</Problem>
          <Button kind="main" onPress={() => void open()}>
            Open the page
          </Button>
        </>
      ) : (
        <>
          <h1>Reaching {name}</h1>
          <p className="waiting" role="status">
            Waiting for the workspace…
          </p>
          <div className="bottom" />
        </>
      )}
      <Button onPress={leaveConnecting}>Cancel</Button>
    </main>
  );
}

function Joined({ joining }: { joining: Connecting }) {
  const workspace = useWorkspaces((s) => s.all?.hubs.find((w) => w.id === joining.hub));
  return (
    <Connected to={workspaceName(workspace ?? joining)} action="Done" onPress={leaveConnecting}>
      {workspace && personWords(workspace)} {CHATS_LATER} This phone stays connected by itself.
    </Connected>
  );
}
