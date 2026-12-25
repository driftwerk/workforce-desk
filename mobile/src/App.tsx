import { useEffect, useRef, type ReactNode } from "react";
import { paired, useComputers } from "./computers";
import { openKeys } from "./native";
import { Icon, type IconName } from "./icons";
import { heardNews, useLive } from "./live";
import { show, useNav, type Page, type Tab } from "./nav";
import { Agents } from "./screens/Agents";
import { ChatTab } from "./screens/Chat";
import { NeedPage } from "./screens/Need";
import { Needs, useCount } from "./screens/Needs";
import { Pair, Welcome } from "./screens/Pair";
import { Removed } from "./screens/Removed";
import { SessionPage } from "./screens/Session";
import { Sessions } from "./screens/Sessions";
import { Settings } from "./screens/Settings";
import { ConnectWorkspace } from "./screens/Workspaces";
import { usePaintedTheme } from "./theme";
import { Button } from "./ui";
import { LinkGuard } from "./Markdown";
import { useWorkspaces } from "./workspaces";

const TABS: Record<Tab, { label: string; icon: IconName; screen: () => ReactNode }> = {
  needs: { label: "Needs you", icon: "needs", screen: () => <Needs /> },
  sessions: { label: "Sessions", icon: "sessions", screen: () => <Sessions /> },
  chat: { label: "Chat", icon: "chat", screen: () => <ChatTab /> },
};

const NEWS_MS = 4_000;

const Over = ({ page }: { page: Page }) => {
  switch (page.page) {
    case "session":
      return <SessionPage computer={page.computer} id={page.id} />;
    case "need":
      return <NeedPage computer={page.computer} need={page.key} />;
    case "agents":
      return <Agents />;
    case "settings":
      return <Settings />;
    case "pair":
      return <Pair />;
    case "workspace":
      return <ConnectWorkspace />;
  }
};

/** Takes VoiceOver to the heading of the screen that opened, or that was
 *  come back to. */
const useHeadingRead = (over: Page | undefined): void => {
  const was = useRef(over);
  useEffect(() => {
    if (was.current === over) return;
    was.current = over;
    const heading = document.querySelector<HTMLElement>(over ? ".over h1, .screen.plain h1" : ".tabbed h1");
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }, [over]);
};

export function App() {
  const painted = usePaintedTheme();
  const list = useComputers((s) => s.list);
  const heard = useWorkspaces((s) => s.all !== null);
  const computersLocked = useComputers((s) => s.locked);
  const workspacesLocked = useWorkspaces((s) => s.locked);
  const over = useNav((s) => s.over.at(-1));
  useHeadingRead(over);
  if (computersLocked || workspacesLocked) return <Locked />;
  if (!list || !heard || !painted) return null;
  const removed = list.find((c) => c.link === "removed");
  if (over?.page === "pair") return <Pair />;
  if (over?.page === "workspace") return <ConnectWorkspace />;
  if (removed) return <Removed computer={removed} />;
  if (paired(list).length === 0) return <Welcome />;
  return (
    <LinkGuard>
      <Tabs covered={!!over} />
      {over && (
        <div className="over">
          <Over page={over} />
        </div>
      )}
      <News />
    </LinkGuard>
  );
}

/** The iPhone keeps the app from the keys to its computers and workspaces: it
 *  does while it is locked, and as it unlocks. */
function Locked() {
  return (
    <main className="screen plain">
      <div className="bottom" />
      <h1>Desk can’t open yet</h1>
      <p className="muted lead">The iPhone hasn’t given Desk its keys to your computers and workspaces. Nothing is lost. If it’s unlocked, try again.</p>
      <div className="bottom" />
      <Button kind="main" onPress={() => void openKeys().catch((e: unknown) => console.warn("the keys couldn’t be read:", e))}>
        Try again
      </Button>
    </main>
  );
}

function Tabs({ covered }: { covered: boolean }) {
  const tab = useNav((s) => s.tab);
  const waiting = useCount();
  return (
    <div className="tabbed" inert={covered}>
      {TABS[tab].screen()}
      <nav aria-label="Main">
        {(Object.keys(TABS) as Tab[]).map((t) => (
          <button key={t} type="button" aria-current={t === tab ? "page" : undefined} onClick={() => show(t)}>
            <span className="tab-icon">
              <Icon name={TABS[t].icon} />
              {t === "needs" && waiting > 0 && <span className="count">{waiting}</span>}
            </span>
            {TABS[t].label}
          </button>
        ))}
      </nav>
    </div>
  );
}

/** What became of an answer, for a moment. */
function News() {
  const news = useLive((s) => s.news);
  useEffect(() => {
    if (!news) return;
    const timer = setTimeout(heardNews, NEWS_MS);
    return () => clearTimeout(timer);
  }, [news]);
  return (
    <p className="news" role="status" data-shown={news !== null}>
      {news}
    </p>
  );
}
