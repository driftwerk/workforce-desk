import { useContext } from "react";
import { Host } from "../Markdown";
import { NOTICES, type Notice } from "../notices";
import { Bar } from "../ui";

/** What Desk is made with, and whose it is. */
export function Licences() {
  return (
    <main className="screen notices">
      <Bar title="Licences" />
      {NOTICES.map((notice, i) => (
        <Entry key={i} notice={notice} />
      ))}
    </main>
  );
}

function Entry({ notice: { kind, pieces } }: { notice: Notice }) {
  const { openUrl } = useContext(Host);
  const Tag = kind === "heading" ? "h2" : "p";
  return (
    <Tag data-kind={kind}>
      {pieces.map(({ text, isLink }, i) =>
        isLink ? (
          <a
            key={i}
            href={text}
            onClick={(e) => {
              e.preventDefault();
              openUrl?.(text);
            }}
          >
            {text}
          </a>
        ) : (
          text
        ),
      )}
    </Tag>
  );
}
