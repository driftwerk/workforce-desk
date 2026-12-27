import { useEffect, useRef, type ReactNode } from "react";
import { paired, useComputers } from "./computers";
import { openKeys } from "./native";
import { Icon, type IconName } from "./icons";
import { heardNews, useLive } from "./live";
import { show, useNav, type Page, type Tab } from "./nav";
import { AddVoice } from "./screens/AddVoice";
import { Agents } from "./screens/Agents";
import { ChatTab } from "./screens/Chat";
import { Licence } from "./screens/Licence";
import { Licences } from "./screens/Licences";
import { NeedPage } from "./screens/Need";
import { Needs, useCount } from "./screens/Needs";
import { Pair, Welcome } from "./screens/Pair";
import { Removed } from "./screens/Removed";
import { SessionPage } from "./screens/Session";
import { Sessions } from "./screens/Sessions";
import { DefaultVoice, Sounds } from "./screens/Sounds";
import { Talking } from "./screens/Talking";
import { ThreadPage } from "./screens/Thread";
import { Threads } from "./screens/Threads";
import { Settings } from "./screens/Settings";
import { Voice } from "./screens/Voice";
import { ConnectWorkspace } from "./screens/Workspaces";
import { TalkBar } from "./TalkBar";
import { usePaintedTheme } from "./theme";
import { Button, readHeading } from "./ui";
import { useWorkspaces } from "./workspaces";
import { LinkGuard } from "./Markdown";

const TABS: Record<Tab, { label: string; icon: IconName; screen: () => ReactNode }> = {
  needs: { label: "Needs you", icon: "needs", screen: () => <Needs /> },
  sessions: { label: "Sessions", icon: "sessions", screen: () => <Sessions /> },
  chat: { label: "Chat", icon: "chat", screen: () => <ChatTab /> },
  threads: { label: "Threads", icon: "threads", screen: () => <Threads /> },
};

const NEWS_MS = 4_000;

const Over = ({ page }: { page: Page }) => {
  switch (page.page) {
    case "session":
      return <SessionPage computer={page.computer} id={page.id} />;
    case "need":
      return <NeedPage computer={page.computer} need={page.key} />;
    case "thread":
      return <ThreadPage key={`${page.computer}/${page.agent}#${page.parent}`} computer={page.computer} agent={page.agent} parent={page.parent} find={page.find} />;
    case "talk":
      return <Talking key={page.at} at={page.at} />;
    case "agents":
      return <Agents />;
    case "settings":
      return <Settings />;
    case "voice":
      return <Voice />;
    case "sounds":
      return <Sounds at={page.at} />;
    case "defaultVoice":
      return <DefaultVoice computer={page.computer} />;
    case "addVoice":
      return <AddVoice computer={page.computer} whose={page.for} />;
    case "licences":
      return <Licences />;
    case "licence":
      return <Licence of={page.of} />;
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
    if (over) readHeading();
    else readHeading(".tabbed h1");
  }, [over]);
};

/** Every screen, under whom the person talks with where that isn't what the
 *  screen shows. */
export function App() {
  const painted = usePaintedTheme();
  const isKnown = useComputers((s) => !!s.list || s.locked);
  const over = useNav((s) => s.over.at(-1));
  useHeadingRead(over);
  if (!painted || !isKnown) return null;
  return (
    <LinkGuard>
      {over?.page !== "talk" && <TalkBar />}
      <div className="stage">
        <Screens over={over} />
      </div>
    </LinkGuard>
  );
}

/** Talking stays in view whatever becomes of the rest of the app. */
function Screens({ over }: { over: Page | undefined }) {
  const { list, locked } = useComputers();
  const workspaces = useWorkspaces();
  const removed = list?.find((c) => c.link === "removed");
  const hasPlaces = !locked && !!list && !removed && (paired(list).length > 0 || !!workspaces.all?.hubs.length);
  if (over?.page !== "talk") {
    if (locked) return <Locked />;
    if (over?.page === "pair") return <Pair />;
    if (over?.page === "workspace") return <ConnectWorkspace />;
    if (removed) return <Removed computer={removed} />;
    if (!hasPlaces) return workspaces.all || workspaces.locked ? <Welcome /> : null;
  }
  return (
    <>
      {hasPlaces && <Tabs covered={!!over} />}
      {over && (
        <div className="over">
          <Over page={over} />
        </div>
      )}
      <News />
    </>
  );
}

/** The iPhone keeps the app from the keys to its computers: it
 *  does while it is locked, and as it unlocks. */
function Locked() {
  return (
    <main className="screen plain">
      <div className="bottom" />
      <h1>Desk can’t open yet</h1>
      <p className="muted lead">The iPhone hasn’t given Desk its keys to your computers. Nothing is lost. If it’s unlocked, try again.</p>
      <div className="bottom" />
      <Button kind="main" onPress={() => void openKeys().catch((e: unknown) => console.warn("the keys couldn’t be read:", e))}>
        Try again
      </Button>
    </main>
  );
}

function Tabs({ covered }: { covered: boolean }) {
  const hasComputers = paired(useComputers((s) => s.list)).length > 0;
  const tab = useNav((s) => s.tab) ?? (hasComputers ? "sessions" : "chat");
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
