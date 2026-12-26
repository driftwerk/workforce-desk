import { useState, type FormEvent } from "react";
import { normaliseHubUrl } from "../../../src/hubs/address";
import { useChange } from "../change";
import { paired, useComputers } from "../computers";
import { Icon } from "../icons";
import { disconnectWorkspace, openApproval, openKeys, renameWorkspace, untoldSeen, type Connecting, type Workspace } from "../native";
import { push } from "../nav";
import { leftIn } from "../outbox";
import { usePhoneName } from "../phone";
import { ConnectAgain } from "../Place";
import { nameAmong, usePlaces, workspaceName } from "../places";
import { NO_MESSAGES, useChats } from "../chat";
import { openThrough } from "../through";
import { Button, Connected, Ended, IconButton, NameField, Problem, Sheet, useStepRead } from "../ui";
import { CONNECTING_ENDS, lostWords, personWords, WORKSPACE_STATES, workspaceTrouble } from "../words";
import { askWhereItStands, connect, leaveConnecting, stop, useWorkspaces } from "../workspaces";
import { NamePhone } from "./Pair";

/** The workspaces this phone is connected to, and connecting another. */
export function WorkspaceList() {
  const { all, locked } = useWorkspaces();
  const [open, setOpen] = useState<string | null>(null);
  const hubs = all?.hubs ?? [];
  const places = usePlaces();
  const hasComputer = useComputers((s) => paired(s.list).length > 0);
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
                  <b>{nameAmong(w, places)}</b>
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
      <Button onPress={hasComputer ? openThrough : () => push({ page: "workspace" })}>{hubs.length > 0 ? "Connect another workspace" : "Connect a workspace"}</Button>
      {chosen && <WorkspaceSheet key={chosen.id} workspace={chosen} onClose={() => setOpen(null)} />}
    </section>
  );
}

function WorkspaceSheet({ workspace, onClose }: { workspace: Workspace; onClose: () => void }) {
  const { id, address, state } = workspace;
  const name = workspaceName(workspace);
  const outbox = useChats((s) => s.outboxes[id] ?? NO_MESSAGES);
  const [leaving, setLeaving] = useState(false);
  const { busy, problem, change } = useChange(onClose);
  if (leaving)
    return (
      <Sheet title={`Disconnect ${name}?`} onClose={onClose}>
        <p>It’s told to forget this phone, and everything from it is deleted here. {lostWords(leftIn(outbox))} You can connect it again.</p>
        <Problem>{problem}</Problem>
        <Button kind="danger" busy={busy} onPress={() => void change(disconnectWorkspace(id))}>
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
      <p role="status">{state === "checking" ? WORKSPACE_STATES.checking : (trouble ?? `${personWords(workspace)} Its agents are in Chat.`)}</p>
      {state === "signedOut" && <ConnectAgain workspace={workspace} main />}
      {(state === "unreachable" || state === "unwell") && <Button onPress={() => askWhereItStands(id)}>Try again</Button>}
      <Problem>{problem}</Problem>
      <NameField name={name} onSave={(words) => void change(renameWorkspace(id, words))} />
      <Button kind="danger" onPress={() => setLeaving(true)}>
        Disconnect
      </Button>
      <Button onPress={onClose}>Close</Button>
    </Sheet>
  );
}

/** Connecting a workspace: its address, letting this phone in on its page,
 *  and connected. */
export function ConnectWorkspace({ note }: { note?: string }) {
  const joining = useWorkspaces((s) => s.all?.joining ?? null);
  const phone = usePhoneName();
  const [address, setAddress] = useState(joining?.address ?? "");
  useStepRead(joining?.step.type ?? "address");
  if (!joining) return <Address address={address} phone={phone} note={note} onChange={setAddress} />;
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

function Address({ address, phone, note, onChange }: { address: string; phone: string | null; note: string | undefined; onChange: (address: string) => void }) {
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
      {note && <p className="muted lead">{note}</p>}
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
      {workspace && personWords(workspace)} Its agents are in Chat, beside those of your computers. This phone stays connected by itself.
    </Connected>
  );
}
