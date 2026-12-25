import { RichHostProvider, RichMarkdown, type RichHost } from "@workforce/rich";
import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { openLink } from "./native";
import { Button, Sheet } from "./ui";

/** What the app hands to the iPhone to open. */
const OPENS: readonly string[] = ["https:", "http:", "mailto:"];

const opens = (url: string): boolean => URL.canParse(url) && OPENS.includes(new URL(url).protocol);

const Host = createContext<RichHost>({});

/** Around what draws Markdown from a computer: a link opens nothing until
 *  the person has seen where it goes, and no picture is fetched. */
export function LinkGuard({ children }: { children: ReactNode }) {
  const [asked, ask] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const host = useMemo<RichHost>(
    () => ({
      openUrl: (url) => {
        setProblem(opens(url) ? null : "A phone can’t open this kind of link.");
        ask(url);
      },
      remoteImages: "link",
    }),
    [],
  );
  const open = (url: string) =>
    openLink(url).then(
      () => ask(null),
      () => setProblem("This couldn’t be opened."),
    );
  return (
    <RichHostProvider host={host}>
      <Host.Provider value={host}>{children}</Host.Provider>
      {asked && (
        <Sheet title="Open this link?" onClose={() => ask(null)}>
          <p className="address">{asked}</p>
          {problem ? (
            <p className="problem" role="alert">
              {problem}
            </p>
          ) : (
            <Button kind="main" onPress={() => void open(asked)}>
              {asked.startsWith("mailto:") ? "Write an email" : "Open in the browser"}
            </Button>
          )}
          <Button onPress={() => ask(null)}>{problem ? "Close" : "Cancel"}</Button>
        </Sheet>
      )}
    </RichHostProvider>
  );
}

/** Around a message whose forms can be answered: `submit` takes an answer
 *  and says whether it was sent. */
export function Answerable({ answered, submit, children }: { answered: boolean; submit: NonNullable<RichHost["submitForm"]>; children: ReactNode }) {
  const outer = useContext(Host);
  const host = useMemo<RichHost>(() => ({ ...outer, answered, submitForm: submit }), [outer, answered, submit]);
  return <RichHostProvider host={host}>{children}</RichHostProvider>;
}

export function Markdown({ text }: { text: string }) {
  return (
    <div className="words">
      <RichMarkdown text={text} />
    </div>
  );
}
