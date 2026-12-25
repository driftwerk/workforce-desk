import { useContext, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { RichHostProvider, type FormField, type RichHost } from "@workforce/rich";
import { formsIn, type FormBlock } from "../../src/chat/forms";
import { fill, filledIn, type Filled } from "./chat";
import { Host, Markdown } from "./Markdown";

type Submit = NonNullable<RichHost["submitForm"]>;

/** Around what can be answered: `submit` takes an answer and says whether it
 *  was sent; without it nothing can be. */
function Answerable({ answered, submit, children }: { answered: boolean; submit?: Submit; children: ReactNode }) {
  const outer = useContext(Host);
  const host = useMemo<RichHost>(() => ({ ...outer, answered, submitForm: submit }), [outer, answered, submit]);
  return <RichHostProvider host={host}>{children}</RichHostProvider>;
}

/** What `row`, a field's on the screen, holds now. */
const valueIn = (row: Element, { type, options, multiple }: FormField): Filled[string] => {
  const inputs = [...row.querySelectorAll("input")];
  const on = (options ?? []).filter((_, i) => inputs[i]?.checked).map((o) => o.value);
  if (type === "radio") return on[0] ?? "";
  if (type === "checkbox") return options ? on : !!inputs[0]?.checked;
  const select = row.querySelector("select");
  if (select) return multiple ? [...select.selectedOptions].map((o) => o.value) : select.value;
  return row.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea")?.value ?? "";
};

const typedIn = (drawn: Element, { form }: FormBlock): Filled => {
  const rows = drawn.querySelectorAll(".wf-form-field");
  return Object.fromEntries(form.fields.filter((f) => f.type !== "hidden").map((f, i) => [f.name, rows[i] ? valueIn(rows[i], f) : ""]));
};

/** `payload` with what the person had filled in as its starting values. */
const asFilled = ({ payload }: FormBlock, filled: Filled): string => {
  const fields = (payload.fields as { name: string; value?: unknown }[]).map((f) => ({ ...f, value: filled[f.name.trim()] ?? f.value }));
  return `\`\`\`wf-form\n${JSON.stringify({ ...payload, fields })}\n\`\`\``;
};

/** A form, as the person left it: what they fill in is kept while the app is
 *  open, wherever else they go in it. */
function Form({ at, slot, block, answered, submit }: { at: string; slot: string; block: FormBlock; answered: boolean; submit?: Submit }) {
  const [text] = useState(() => asFilled(block, filledIn(at, slot)));
  return (
    <Answerable answered={answered} submit={submit}>
      <div onChange={(e: FormEvent<HTMLDivElement>) => fill(at, slot, typedIn(e.currentTarget, block))}>
        <Markdown text={text} />
      </div>
    </Answerable>
  );
}

/** What an agent wrote. Each form in it locks as it is answered, by
 *  `answered` in their order, and its exercises once `practised`. */
export function Reply({ at, id, text, answered = [], practised, submit }: { at: string; id: string; text: string; answered?: readonly boolean[]; practised: boolean; submit?: Submit }) {
  const blocks = useMemo(() => (text.includes("wf-form") ? formsIn(text) : []), [text]);
  const lines = text.split(/\r?\n/);
  const nested = blocks.flatMap((b, n) => (b.nested ? [!!answered[n]] : []));
  const words = (from: number, to?: number) => {
    const part = lines.slice(from, to).join("\n");
    return part.trim() === "" ? null : (
      <Answerable key={`words-${from}`} answered={practised || (nested.length > 0 && nested.every(Boolean))} submit={submit}>
        <Markdown text={part} />
      </Answerable>
    );
  };
  const alone = blocks.flatMap((block, n) => (block.nested ? [] : [{ block, n }]));
  return (
    <>
      {alone.map(({ block, n }, i) => [
        words(alone[i - 1]?.block.to ?? 0, block.from),
        <Form key={`form-${n}`} at={at} slot={`${id}#${n}`} block={block} answered={!!answered[n]} submit={submit} />,
      ])}
      {words(alone.at(-1)?.block.to ?? 0)}
    </>
  );
}
