import { forgetPlace, usePlansUi } from "../floor/planLinks";
import { AccountNeeds } from "../floor/AccountNeeds";
import { PlanCards, windowLabel } from "../floor/PlanCards";
import { useTopBarAccounts } from "../floor/TopBarUsage";
import { barsOf, moveInTopBar, placed, setTopBarPercent, setTopBarSide, showInTopBar, showLimit, useTopBarUi, type Side } from "../floor/topBar";
import { WorkUsageCard } from "../floor/WorkUsageCard";
import { SwitchRow } from "../ui/SwitchRow";

/** Your plans: what your accounts need, one card per account and what
 *  your work used of them, the top bar's meters, and the places you said
 *  not to ask about ("Don't ask"), to bring back. */
export function Plans() {
  const ui = usePlansUi();
  const hidden = Object.entries(ui.links).flatMap(([key, l]) => ("hidden" in l ? [{ key, label: l.label }] : []));
  return (
    <section className="settings-pane" aria-label="Plans">
      <h1 className="display-lg">Plans</h1>
      <p className="muted">One card per account you use, Claude or ChatGPT, and every place it's used.</p>
      <AccountNeeds />
      <PlanCards />
      <WorkUsageCard />
      <TopBar />
      <section className="prov-section" aria-label="Hidden">
        <h2 className="field-label">Hidden</h2>
        <p className="faint small">Places you said not to ask about. Shown again, one waits under “Not matched” for you to say which account it is.</p>
        {hidden.length === 0 ? (
          <p className="faint small">None.</p>
        ) : (
          <div className="hub-list">
            {hidden.map((h) => (
              <div key={h.key} className="hub-row">
                <span className="hub-name">
                  <b>{h.label}</b>
                </span>
                <button type="button" className="btn" onClick={() => forgetPlace(h.key)}>
                  Show again
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </section>
  );
}

/** Which accounts' usage shows in the window's top strip, on which side of
 *  the centre, in what order, and which of their limits. */
function TopBar() {
  const ui = useTopBarUi();
  const { accounts, now } = useTopBarAccounts();
  const shown = placed(ui, accounts);
  const rest = accounts.filter((a) => !shown.some((p) => p.account.key === a.key)).map((account) => ({ account, item: null }));
  const rows = [...shown, ...rest];
  return (
    <section className="prov-section" aria-label="Top bar">
      <h2 className="field-label">Top bar</h2>
      <p className="faint small">
        Your plans’ usage in the strip along the top of the window, left or right of the conversation you’re talking in. Green, then amber from 60%, then red from 90%.
        Order runs top to bottom, left to right.
      </p>
      {rows.length === 0 ? (
        <p className="faint small">No plans yet. They show here once Desk has read one.</p>
      ) : (
        <div className="hub-list">
          {rows.map(({ account: a, item }) => {
            const bars = barsOf(a.reading, now);
            const at = item ? shown.findIndex((x) => x.item === item) : -1;
            return (
              <div key={a.key} className="hub-row topbar-row">
                <span className="hub-name">
                  <b>{a.name}</b>
                  <span className="faint small">
                    {[a.sub, ...bars.map((b) => `${windowLabel(b.minutes).toLowerCase()} ${b.used}%`)].filter(Boolean).join(" · ") || "No reading yet"}
                  </span>
                </span>
                {item && (
                  <>
                    {bars.length > 1 && (
                      <span className="topbar-limits" role="group" aria-label={`Limits shown for ${a.name}`}>
                        {bars.map((b) => {
                          const on = !item.hidden.includes(b.minutes);
                          return (
                            <button key={b.minutes} type="button" className={`chip-btn${on ? " on" : ""}`} aria-pressed={on} onClick={() => showLimit(item.key, b.minutes, !on)}>
                              {windowLabel(b.minutes)}
                            </button>
                          );
                        })}
                      </span>
                    )}
                    <div className="seg" role="radiogroup" aria-label={`Side for ${a.name}`}>
                      {(["left", "right"] as Side[]).map((side) => (
                        <button key={side} type="button" role="radio" aria-checked={item.side === side} onClick={() => setTopBarSide(item.key, side)}>
                          {side === "left" ? "Left" : "Right"}
                        </button>
                      ))}
                    </div>
                    <span className="topbar-move">
                      <button type="button" className="btn btn-sm" aria-label={`Move ${a.name} earlier`} disabled={at <= 0} onClick={() => moveInTopBar(item.key, -1, accounts)}>
                        ↑
                      </button>
                      <button type="button" className="btn btn-sm" aria-label={`Move ${a.name} later`} disabled={at === shown.length - 1} onClick={() => moveInTopBar(item.key, 1, accounts)}>
                        ↓
                      </button>
                    </span>
                  </>
                )}
                <label className="topbar-show">
                  <input type="checkbox" checked={!!item} onChange={(e) => showInTopBar(a.key, e.target.checked, accounts)} />
                  Show
                </label>
              </div>
            );
          })}
        </div>
      )}
      {shown.length > 0 && <SwitchRow label="Percentages" sub="Each bar says how much of its limit is used." on={ui.percent} onChange={setTopBarPercent} />}
    </section>
  );
}
