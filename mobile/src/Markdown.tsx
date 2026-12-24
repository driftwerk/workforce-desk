import { RichHostProvider, RichMarkdown, type RichHost } from "@workforce/rich";
import { useMemo, useState, type ReactNode } from "react";
import { openLink } from "./native";
import { Button, Sheet } from "./ui";

/** Around what draws Markdown from a computer: a link opens nothing until
 *  the person has seen where it goes, and no picture is fetched. */
export function LinkGuard({ children }: { children: ReactNode }) {
  const [asked, ask] = useState<string | null>(null);
  const host = useMemo<RichHost>(() => ({ openUrl: ask, remoteImages: "link" }), []);
  return (
    <RichHostProvider host={host}>
      {children}
      {asked && (
        <Sheet title="Open this link?" onClose={() => ask(null)}>
          <p className="address">{asked}</p>
          <Button
            kind="main"
            onPress={() => {
              ask(null);
              openLink(asked).catch((e: unknown) => console.warn("a link couldn’t be opened:", e));
            }}
          >
            Open in the browser
          </Button>
          <Button onPress={() => ask(null)}>Cancel</Button>
        </Sheet>
      )}
    </RichHostProvider>
  );
}

/** What an agent wrote, as Markdown. */
export function Markdown({ text }: { text: string }) {
  return (
    <div className="words">
      <RichMarkdown text={text} />
    </div>
  );
}
