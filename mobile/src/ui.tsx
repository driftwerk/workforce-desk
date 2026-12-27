import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import type { Look } from "../../src/floor/background";
import type { Engine } from "../../src/hub/types";
import { ENGINE_MARK, markFor, tokenVar } from "../../src/theme/tokens";
import { Icon, type IconName } from "./icons";
import { reconnect, type Computer } from "./native";
import { back, push } from "./nav";
import { linkWords, troubleWith } from "./words";

/** Takes VoiceOver to `el`, which nothing is done by. */
export const goOnFrom = (el: HTMLElement | null | undefined): void => {
  if (!el) return;
  el.tabIndex = -1;
  el.focus({ preventScroll: true });
};

/** Takes VoiceOver to the heading of the screen that is shown. */
export const readHeading = (within = ".over h1, .screen.plain h1"): void => goOnFrom(document.querySelector<HTMLElement>(within));

/** Has each `step` of a screen after its first read out as it comes, by its
 *  heading. */
export const useStepRead = (step: string, within?: string): void => {
  const was = useRef(step);
  useEffect(() => {
    if (was.current === step) return;
    was.current = step;
    readHeading(within);
  }, [step, within]);
};

export function Button({
  children,
  kind = "plain",
  busy = false,
  disabled = false,
  onPress,
}: {
  children: ReactNode;
  kind?: "main" | "plain" | "danger";
  busy?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <button type="button" className={`button ${kind}`} disabled={disabled || busy} aria-busy={busy} onClick={onPress}>
      {children}
    </button>
  );
}

export function IconButton({
  icon,
  label,
  marked = false,
  lit = false,
  busy = false,
  disabled = false,
  onPress,
}: {
  icon: IconName;
  label: string;
  /** Whether something behind it needs the person: `label` says what. */
  marked?: boolean;
  /** Whether what it leads to is going on. */
  lit?: boolean;
  busy?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <button type="button" className="icon-button" data-marked={marked || undefined} data-lit={lit || undefined} aria-busy={busy || undefined} aria-label={label} disabled={disabled} onClick={onPress}>
      <Icon name={icon} />
    </button>
  );
}

export function Title({ children, note, action }: { children: ReactNode; note?: ReactNode; action?: ReactNode }) {
  return (
    <header className="title">
      <div>
        <h1>{children}</h1>
        {note && <p className="muted">{note}</p>}
      </div>
      {action}
    </header>
  );
}

/** The bar over a screen that covers the tabs, or a chat. */
export function Bar({ title, note, mark, about, action, onBack = back, leaves }: { title: string; note?: ReactNode; mark?: ReactNode; /** What the title leads to. */ about?: { label: string; onPress: () => void }; action?: ReactNode; onBack?: (() => void) | null; /** What going back does, where that is to be said. */ leaves?: string }) {
  return (
    <header className="bar">
      {onBack && <IconButton icon={leaves ? "down" : "back"} label={leaves ?? "Back"} onPress={onBack} />}
      {mark}
      <div className="bar-words">
        <h1>
          <span>{title}</span>
          {about && <Icon name="next" size={14} />}
        </h1>
        {note && <p>{note}</p>}
        {about && <button type="button" className="bar-about" aria-label={about.label} onClick={about.onPress} />}
      </div>
      {action}
    </header>
  );
}

const INITIALS: Partial<Record<Engine, string>> = { claude: "cc", codex: "cx", devin: "dv" };

/** Who something is at a glance: an engine's letters or a name's first, in
 *  the ring that says what it's doing. */
export function Mark({ name, engine, look, small = false, large = false }: { name: string; engine?: Engine | null; look?: Look; small?: boolean; large?: boolean }) {
  const letters = (engine && INITIALS[engine]) ?? ([...name.trim()][0] ?? "?").toUpperCase();
  return (
    <span className={`mark${small ? " small" : ""}${large ? " large" : ""}`} data-look={look} aria-hidden="true">
      <span style={{ background: tokenVar(engine ? ENGINE_MARK : markFor(name)) }}>{letters}</span>
    </span>
  );
}

/** Where a computer stands, above what is its. */
export function ComputerLine({ computer }: { computer: Computer }) {
  return (
    <div className="computer-line">
      <h2>{computer.name}</h2>
      <span data-link={computer.link}>{linkWords(computer)}</span>
    </div>
  );
}

/** Why a computer can't be reached, and trying it again; in a `strip` when
 *  there's nothing the person can do. */
export function TroubleCard({ computer, strip = false }: { computer: Computer; strip?: boolean }) {
  const trouble = troubleWith(computer);
  if (!trouble) return null;
  if (strip && !trouble.retry)
    return (
      <p className="strip" role="status">
        {trouble.title}. {trouble.text}
      </p>
    );
  return (
    <section className="card trouble" role="status">
      <div>
        <h3>{trouble.title}</h3>
        <p className="muted">{trouble.text}</p>
      </div>
      {trouble.retry && <Button onPress={() => void reconnect(computer.id)}>Try again</Button>}
    </section>
  );
}

/** The end of connecting something, over the whole screen. */
export function Connected({ to, children, action, onPress }: { to: string; children: ReactNode; action: string; onPress: () => void }) {
  return (
    <main className="screen plain">
      <span className="badge">
        <Icon name="check" size={36} />
      </span>
      <h1>You’re connected to {to}</h1>
      <p className="muted lead">{children}</p>
      <div className="bottom" />
      <Button kind="main" onPress={onPress}>
        {action}
      </Button>
    </main>
  );
}

/** Why connecting something ended without it, and what the person can do. */
export function Ended({ title, text, children, onBack = back }: { title: string; text: string; children: ReactNode; onBack?: () => void }) {
  return (
    <main className="screen plain">
      <IconButton icon="back" label="Back" onPress={onBack} />
      <h1>{title}</h1>
      <p className="muted lead">{text}</p>
      <div className="bottom" />
      {children}
    </main>
  );
}

export const Problem = ({ children }: { children: string | null }) =>
  children && (
    <p className="problem" role="alert">
      {children}
    </p>
  );

/** What the person calls something on this phone, to change. */
export function NameField({ name, onSave }: { name: string; onSave: (name: string) => void }) {
  const [draft, setDraft] = useState(name);
  const words = draft.trim();
  return (
    <>
      <label className="field">
        Name on this phone
        <input value={draft} maxLength={64} autoCapitalize="words" onChange={(e) => setDraft(e.target.value)} />
      </label>
      <Button kind="main" disabled={!words || words === name} onPress={() => onSave(words)}>
        Save the name
      </Button>
    </>
  );
}

/** What the person can do on a screen, at its foot. */
export const Foot = ({ children, ref }: { children: ReactNode; ref?: Ref<HTMLElement> }) => (
  <footer className="foot" ref={ref}>
    {children}
  </footer>
);

/** What a screen of the computers' says while there is none. */
export const NoComputer = ({ title }: { title: string }) => (
  <>
    <Empty title={title}>This comes from Desk on your computer. Connect it to see it here.</Empty>
    <Button kind="main" onPress={() => push({ page: "pair" })}>
      Connect my computer
    </Button>
  </>
);

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <h2>{title}</h2>
      {children && <p className="muted">{children}</p>}
    </div>
  );
}

/** A question over the screen, closed by its own buttons or beside it. */
export function Sheet({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const before = document.activeElement;
    dialog.current?.showModal();
    heading.current?.focus();
    return () => {
      if (before instanceof HTMLElement) before.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog ref={dialog} className="sheet" aria-label={title} onCancel={onClose} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet-body">
        <h2 ref={heading} tabIndex={-1}>
          {title}
        </h2>
        {children}
      </div>
    </dialog>
  );
}
