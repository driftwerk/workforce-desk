import { AgentMarkdown } from "../mentions/AgentMarkdown";
import { Mentions } from "../mentions/Mentions";
import { useId, useMemo, useState, type ReactNode } from "react";
import { ImageBudget } from "../shell/RemoteImage";
import { leadOf } from "./roundup";

/** Words laid out as they were written: lists, links and code as such. */
export const Rich = ({ text }: { text: string }) => (
  <div className="rnd-rich rich">
    <ImageBudget>
      <AgentMarkdown text={text} />
    </ImageBudget>
  </div>
);

/** Words of any length: a short lead in plain words, and the rest of them,
 *  laid out as they were written, on asking. `label` goes before the lead,
 *  `after` behind it. */
export function Words({ text, className, ask = "Read more", label, after }: { text: string; className?: string; ask?: string; label?: ReactNode; after?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const rest = useId();
  const { lead, more } = useMemo(() => leadOf(text), [text]);
  if (!lead) return null;
  return (
    <>
      <p className={className}>
        {label}
        {label && " "}
        <Mentions text={lead} />
        {after}
      </p>
      {more && (
        <>
          <button type="button" className="link rnd-more" aria-expanded={open} aria-controls={rest} onClick={() => setOpen((o) => !o)}>
            {open ? "Show less" : ask} <span aria-hidden>{open ? "‹" : "›"}</span>
          </button>
          <div id={rest} hidden={!open}>
            {open && <Rich text={more} />}
          </div>
        </>
      )}
    </>
  );
}
