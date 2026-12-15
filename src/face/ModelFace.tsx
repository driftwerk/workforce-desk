import { useEffect, useRef } from "react";
import type { Shown } from "./model";
import type { Senses } from "./motion";
import { useMotion } from "./Rig";

/** A model's face, opened into its box by `open` and moved as Desk's own
 *  drawing is; tells `opened` who made it, or `failed` why it couldn't be
 *  shown. */
export function ModelFace({
  open,
  senses,
  className,
  opened,
  failed,
}: {
  open: (box: HTMLElement) => Promise<Shown>;
  senses: (now: number) => Senses;
  className: string;
  opened?: (face: Shown) => void;
  failed: (why: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const shown = useRef<Shown | null>(null);
  const told = useRef({ opened, failed });
  told.current = { opened, failed };

  useEffect(() => {
    let gone = false;
    void open(box.current!).then(
      (face) => {
        if (gone) return face.dispose();
        shown.current = face;
        told.current.opened?.(face);
      },
      (e: unknown) => {
        if (!gone) told.current.failed(e instanceof Error ? e.message : String(e));
      },
    );
    return () => {
      gone = true;
      shown.current?.dispose();
      shown.current = null;
    };
  }, [open]);

  useMotion(senses, (pose, dt) => shown.current?.show(pose, dt));

  return <div ref={box} className={`face face-model ${className}`} aria-hidden="true" />;
}
