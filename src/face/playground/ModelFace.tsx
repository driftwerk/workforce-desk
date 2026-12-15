import { useEffect, useRef, useState } from "react";
import type { Senses } from "../motion";
import { useMotion } from "../Rig";
import type { Shown } from "./faces";

/** A model's face, opened into its box by `open` and moved like Desk's
 *  own; says who made it and on what terms, or why it couldn't be shown. */
export function ModelFace({ open, senses }: { open: (box: HTMLElement) => Promise<Shown>; senses: (now: number) => Senses }) {
  const box = useRef<HTMLDivElement>(null);
  const shown = useRef<Shown | null>(null);
  const [said, setSaid] = useState<{ terms: string } | { failed: string } | null>(null);

  useEffect(() => {
    let gone = false;
    setSaid(null);
    void open(box.current!).then(
      (face) => {
        if (gone) return face.dispose();
        shown.current = face;
        setSaid({ terms: face.terms });
      },
      (e: unknown) => !gone && setSaid({ failed: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      gone = true;
      shown.current?.dispose();
      shown.current = null;
    };
  }, [open]);

  useMotion(senses, (pose, dt) => shown.current?.show(pose, dt));

  return (
    <>
      <div ref={box} className="face playground-face playground-model">
        {!said && <p className="playground-loading">Fetching the model…</p>}
      </div>
      {said && ("failed" in said ? <p className="playground-note">{said.failed}</p> : <p className="playground-terms">{said.terms}</p>)}
    </>
  );
}
