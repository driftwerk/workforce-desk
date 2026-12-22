import { useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { agoText } from "../board/ticketRich";
import { useChat } from "../chat/store";
import { useDesk } from "../hub/store";
import { SideSection } from "../shell/SideSection";
import { Badge, needsYou } from "../ui/Badge";
import type { Need } from "./api";
import { allNeeds, needsHubs, openNeed, readAllNeeds, READ_EVERY_MS, useNeedsYou, type Held } from "./store";
import "../styles/needs.css";

/** What a row says under its title: who it is from, what waits, and how
 *  long it has. */
export const rowMeta = (need: Need, now: number): string =>
  [
    need.source,
    need.state === "snoozed" && need.snoozedUntil
      ? `until ${new Date(need.snoozedUntil).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
      : need.blocking
        ? "work waits"
        : "follow-up",
    agoText(need.since, now).replace(/ ago$/, ""),
  ]
    .filter(Boolean)
    .join(" · ");

function Row({ held, now }: { held: Held; now: number }) {
  const { hubId, need } = held;
  const picked = useNeedsYou((s) => s.picked?.hubId === hubId && s.picked.id === need.id);
  const on = useDesk((s) => s.view === "needs") && picked;
  return (
    <li className="gi-wrap side-item">
      <button type="button" className={`gi need-row${on ? " on" : ""}`} aria-current={on ? "page" : undefined} onClick={() => openNeed(hubId, need.id)}>
        <span className={`dot ${need.blocking && need.state === "open" ? "dot-blocked" : "dot-none"}`} aria-hidden="true" />
        <span className="need-row-text">
          <span className="gi-name">{need.title}</span>
          <span className="need-row-meta tiny faint">{rowMeta(need, now)}</span>
        </span>
      </button>
    </li>
  );
}

function Group({ label, rows, now }: { label: string; rows: Held[]; now: number }) {
  if (!rows.length) return null;
  return (
    <>
      <div className="sec-label need-group">{label}</div>
      <ul className="grp-items" aria-label={label}>
        {rows.map((h) => (
          <Row key={`${h.hubId}/${h.need.id}`} held={h} now={now} />
        ))}
      </ul>
    </>
  );
}

/** Needs you, at the top of the sidebar: what waits on you across your
 *  hubs, work it holds up first, then follow-ups, and what you snoozed
 *  folded at the bottom. Read again once a minute and when Desk comes
 *  back to the front. Hidden while nothing waits. */
export function NeedsSection() {
  const hubs = useChat(useShallow(needsHubs));
  const ids = hubs.map((h) => h.id).join(",");
  const items = useNeedsYou((s) => s.items);
  const [now, setNow] = useState(() => Date.now());
  const [snoozedOpen, setSnoozedOpen] = useState(false);
  useEffect(() => {
    if (!ids) return;
    const read = () => {
      setNow(Date.now());
      void readAllNeeds();
    };
    const every = setInterval(read, READ_EVERY_MS);
    window.addEventListener("focus", read);
    return () => {
      clearInterval(every);
      window.removeEventListener("focus", read);
    };
  }, [ids]);
  const shown = allNeeds(Object.fromEntries(hubs.map((h) => [h.id, items[h.id] ?? []])));
  const open = shown.filter((h) => h.need.state === "open");
  const snoozed = shown.filter((h) => h.need.state === "snoozed");
  if (!open.length && !snoozed.length) return null;
  const count = open.length;
  return (
    <SideSection id="needs" label="Needs you" className="needs-section" marks={count > 0 && <Badge count={count} says={needsYou(count)} tone="needs" />}>
      <Group label="Blocking work" rows={open.filter((h) => h.need.blocking)} now={now} />
      <Group label="Follow-ups" rows={open.filter((h) => !h.need.blocking)} now={now} />
      {snoozed.length > 0 && (
        <>
          <button type="button" className="link tiny need-snoozed-fold" aria-expanded={snoozedOpen} onClick={() => setSnoozedOpen(!snoozedOpen)}>
            {snoozedOpen ? "Hide" : "Show"} {snoozed.length} snoozed
          </button>
          {snoozedOpen && <Group label="Snoozed" rows={snoozed} now={now} />}
        </>
      )}
    </SideSection>
  );
}
