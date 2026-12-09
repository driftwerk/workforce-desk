// The sidebar's Recently ended: sessions you ended yourself, which leave
// the groups as they close (not those a boss closed as finished, nor ones
// removed: those go as they always did). Each resumes from here, where it was
// before; Settings → Sessions keeps the full list.

import { useCallback, useEffect, useRef, useState } from "react";
import { ENGINE_SHORT } from "../engines/engines";
import { keyOf } from "../hub/machines";
import { deskListeners, useDesk } from "../hub/store";
import type { DeskEvent, Session } from "../hub/types";
import { MoreIcon } from "../groups/rows";
import { SideSection } from "../shell/SideSection";
import { Menu } from "../ui/Menu";
import { homeShort } from "../ui/paths";
import { plainError } from "../ui/plainError";
import { resumable } from "./actions";
import { ENDED_SHOWN, resumeEnded, unmarkEnded, useEndedByYou } from "./ended";
import { RemoveSession } from "./LifecycleDialogs";

export function EndedSection() {
  const hub = useDesk((s) => s.hub);
  const [ended, setEnded] = useState<Session[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [menu, setMenu] = useState<{
    s: Session;
    at: { x: number; y: number };
    from: HTMLElement | null;
  } | null>(null);
  const [removing, setRemoving] = useState<Session | null>(null);
  const listed = useRef<Set<string>>(new Set());
  const load = useCallback(async () => {
    if (!hub) return;
    try {
      const yours = useEndedByYou.getState().keys;
      const list = (await hub.closedSessions())
        .filter((s) => yours.includes(keyOf(null, s.id)))
        .sort((a, b) => yours.indexOf(keyOf(null, a.id)) - yours.indexOf(keyOf(null, b.id)))
        .slice(0, ENDED_SHOWN);
      listed.current = new Set(list.map((s) => s.id));
      setEnded(list);
    } catch {
      // Not said: the list stays as it was.
    }
  }, [hub]);
  const marks = useEndedByYou((s) => s.keys);
  useEffect(() => void load(), [load, marks]);
  // One ending, resumed or removed: the list follows.
  useEffect(() => {
    const heard = (e: DeskEvent) => {
      if (e.type === "removed") unmarkEnded(keyOf(null, e.id));
      if (
        e.type === "session" &&
        (e.session.state === "closed" || listed.current.has(e.session.id))
      )
        void load();
    };
    deskListeners.add(heard);
    return () => void deskListeners.delete(heard);
  }, [load]);

  if (!ended?.length) return null;
  const resume = (s: Session) => {
    setProblem(null);
    resumeEnded(keyOf(null, s.id)).then(load, (e: unknown) =>
      setProblem(plainError(e)),
    );
  };
  return (
    <SideSection
      id="ended"
      label="Recently ended"
      title="Sessions you ended, to resume"
    >
      {problem && (
        <p className="small state-blocked side-hint" role="alert">
          {problem}
        </p>
      )}
      <ul className="grp-items" aria-label="Recently ended">
        {ended.map((s) => {
          const name = s.displayName ?? s.name;
          const can = resumable(s);
          return (
            <li key={s.id} className="gi-wrap side-item">
              <button
                type="button"
                className="gi"
                title={
                  can
                    ? `Resume ${name} (${[ENGINE_SHORT[s.engine], homeShort(s.cwd)].filter(Boolean).join(" · ")})`
                    : `${name} can't be resumed`
                }
                disabled={!can}
                onClick={() => resume(s)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({
                    s,
                    at: { x: e.clientX, y: e.clientY },
                    from: e.currentTarget,
                  });
                }}
              >
                <span className="dot dot-none" aria-hidden="true" />
                <span className="gi-name">{name}</span>
              </button>
              <button
                type="button"
                className="icon-btn-sm side-more"
                aria-label={`${name} options`}
                aria-haspopup="menu"
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setMenu({
                    s,
                    at: { x: r.left, y: r.bottom },
                    from: e.currentTarget,
                  });
                }}
              >
                <MoreIcon />
              </button>
            </li>
          );
        })}
      </ul>
      {menu && (
        <Menu
          label={`${menu.s.displayName ?? menu.s.name} options`}
          at={menu.at}
          entries={[
            ...(resumable(menu.s)
              ? [
                  {
                    kind: "item" as const,
                    label:
                      menu.s.origin === "external"
                        ? "Resume in Desk"
                        : "Resume",
                    onSelect: () => resume(menu.s),
                  },
                ]
              : []),
            {
              kind: "item" as const,
              label: "Remove…",
              onSelect: () => setRemoving(menu.s),
            },
          ]}
          onClose={(refocus) => {
            if (refocus) menu.from?.focus();
            setMenu(null);
          }}
        />
      )}
      {removing && (
        <RemoveSession
          session={removing}
          onClose={() => setRemoving(null)}
          onRemoved={() => void load()}
        />
      )}
    </SideSection>
  );
}
