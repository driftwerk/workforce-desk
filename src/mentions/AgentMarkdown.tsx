import { RichMarkdown } from "@workforce/rich";
import { memo, useMemo } from "react";
import { linkMentions } from "./find";
import { useMentions } from "./Mentions";

/** Read again only when its words change: what can be mentioned changes far
 *  more often than what a message says of it. */
const Drawn = memo(function Drawn({ text, streaming }: { text: string; streaming: boolean }) {
  return <RichMarkdown text={text} streaming={streaming} />;
});

/** An agent's markdown, with each ticket and session it mentions as its
 *  link; `streaming` while it is still arriving. */
export function AgentMarkdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  const known = useMentions();
  const linked = useMemo(() => linkMentions(text, known, streaming), [text, known, streaming]);
  return <Drawn text={linked} streaming={streaming} />;
}
