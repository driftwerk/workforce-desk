import { useContext } from "react";
import { Icon } from "../icons";
import { LICENCES, type LicencesOf } from "../licences";
import { Host } from "../Markdown";
import { push } from "../nav";
import { NOTICES, type Notice } from "../notices";
import { Bar } from "../ui";

/** What Desk is made with, and whose it is. */
export function Licences() {
  return (
    <main className="screen notices">
      <Bar title="Licences" />
      <ul className="card rows">
        {(Object.keys(LICENCES) as LicencesOf[]).map((of) => (
          <li key={of}>
            <button type="button" className="row" onClick={() => push({ page: "licence", of })}>
              <span className="row-words">
                <b>{LICENCES[of].title}</b>
                <span className="muted">{LICENCES[of].about}</span>
              </span>
              <Icon name="next" size={18} />
            </button>
          </li>
        ))}
      </ul>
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
