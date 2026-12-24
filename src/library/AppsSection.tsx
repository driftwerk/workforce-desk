import { useMemo } from "react";
import { useDesk } from "../hub/store";
import { SideSection } from "../shell/SideSection";
import { appsOf, openApp, openLibrary, useLibrary, type Held } from "./store";
import "../styles/library.css";

function Row({ held: { hubId, item } }: { held: Held }) {
  const onView = useDesk((s) => s.view === "apps");
  const open = useLibrary((s) => s.app?.hubId === hubId && s.app.id === item.id);
  const on = onView && open;
  return (
    <li className="gi-wrap side-item">
      <button type="button" className={`gi side-app${on ? " on" : ""}`} aria-current={on ? "page" : undefined} onClick={() => openApp({ hubId, id: item.id })}>
        <span className="gi-name">{item.name}</span>
        {item.status === "draft" && <span className="side-app-draft">draft</span>}
      </button>
    </li>
  );
}

/** The sidebar's Apps: each app in your Library, your drafts marked, then
 *  the way to all of them in the Library. Shown once you have one. */
export function AppsSection() {
  const items = useLibrary((s) => s.items);
  const apps = useMemo(() => appsOf(items), [items]);
  if (!apps.length) return null;
  return (
    <SideSection id="apps" label="Apps">
      <ul className="grp-items" aria-label="Apps">
        {apps.map((held) => (
          <Row key={`${held.hubId}/${held.item.id}`} held={held} />
        ))}
        <li className="gi-wrap side-item">
          <button type="button" className="gi side-app side-app-all" onClick={() => openLibrary("app")}>
            <span className="gi-name">All apps in the Library</span>
          </button>
        </li>
      </ul>
    </SideSection>
  );
}
