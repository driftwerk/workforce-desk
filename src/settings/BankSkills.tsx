import { useEffect, useMemo, useRef, useState } from "react";
import { useChat } from "../chat/store";
import type { HubAccount } from "../chat/types";
import { ago } from "../crew/files";
import { hubKey, unavailable } from "../crew/MailSorting";
import { BANK_SKILLS_FEATURE, bankSkillsOf, type BankSkill } from "../hub/bankSkills";
import { Confirm } from "../ui/Confirm";
import { plainError } from "../ui/plainError";

type Load = "loading" | "missing" | { problem: string } | BankSkill[];

/** The helpers you let read your bank, on every hub that keeps them: each
 *  with the accounts it may read, when you allowed it and when it last
 *  read, to revoke. */
export function BankSkills() {
  const hubs = useChat((s) => s.hubs);
  const features = useChat((s) => s.hubFeatures);
  const keeping = useMemo(() => hubs.filter((h) => features[h.id]?.has(BANK_SKILLS_FEATURE)), [hubs, features]);
  if (!keeping.length) return null;
  return (
    <section className="conn-body" aria-label="Helpers that read your bank">
      <p className="small muted">Helpers of yours that read your bank, each only the accounts you ticked for it. What they read stays between you and them.</p>
      {keeping.map((hub) => (
        <HubBankSkills key={hub.id} hub={hub} named={keeping.length > 1} />
      ))}
    </section>
  );
}

function HubBankSkills({ hub, named }: { hub: HubAccount; named: boolean }) {
  const [load, setLoad] = useState<Load>("loading");
  const [asked, setAsked] = useState(0);
  const [revoking, setRevoking] = useState<BankSkill | null>(null);
  const current = useRef(hub);
  current.current = hub;
  const key = hubKey(hub);

  useEffect(() => {
    let live = true;
    setLoad("loading");
    bankSkillsOf(current.current)
      .list()
      .then(
        (skills) => live && setLoad(skills),
        (e: unknown) => live && setLoad(unavailable(e) ? "missing" : { problem: plainError(e) }),
      );
    return () => {
      live = false;
    };
  }, [key, asked]);

  if (load === "missing") return null;
  const where = named ? ` on ${hub.label}` : "";
  const revoke = async (skill: BankSkill) => {
    await bankSkillsOf(hub).revoke(skill.skill);
    setLoad((l) => (Array.isArray(l) ? l.filter((s) => s.skill !== skill.skill) : l));
  };

  return (
    <>
      {named && <b className="small">{hub.label}</b>}
      {load === "loading" && (
        <p className="small faint" role="status">
          Reading which helpers read your bank{where}…
        </p>
      )}
      {typeof load === "object" && "problem" in load && (
        <p className="small state-blocked" role="alert">
          {load.problem}{" "}
          <button type="button" className="link small" onClick={() => setAsked((n) => n + 1)}>
            Try again
          </button>
        </p>
      )}
      {Array.isArray(load) && load.length === 0 && <p className="small faint">No helper reads your bank{where}.</p>}
      {Array.isArray(load) && load.length > 0 && (
        <div className="conn-grid" role="list" aria-label={`Helpers that read your bank${where}`}>
          {load.map((s) => (
            <div key={s.skill} className="conn-card" role="listitem" aria-label={s.skill}>
              <div className="conn-card-head">
                <b className="mono">{s.skill}</b>
              </div>
              <p className="small">{s.accounts.map((a) => a.label).join(", ")}</p>
              <p className="small muted">
                Allowed {ago(s.granted_at)} · {s.last_read_at ? `last read ${ago(s.last_read_at)}` : "hasn’t read it yet"}
              </p>
              <span className="dm-action-buttons conn-actions">
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setRevoking(s)} aria-label={`Revoke ${s.skill}`}>
                  Revoke
                </button>
              </span>
            </div>
          ))}
        </div>
      )}
      {revoking && (
        <Confirm title={`Stop ${revoking.skill} reading your bank?`} action="Revoke" onConfirm={() => revoke(revoking)} onClose={() => setRevoking(null)}>
          <p>It reads none of your accounts from its next run. To let it again, it asks you on its card, and you tick the accounts once more.</p>
        </Confirm>
      )}
    </>
  );
}
