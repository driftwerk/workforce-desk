import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Shown } from "./model";
import type { Senses } from "./motion";
import { useMotion } from "./useMotion";

/** A model's face, opened into its box by `open` and moved as Desk's own
 *  drawing is, with `meanwhile` shown until it has opened; tells `opened`
 *  who made it, or `failed` why it couldn't be shown. */
export function ModelFace({
  open,
  senses,
  className,
  meanwhile,
  opened,
  failed,
}: {
  open: (box: HTMLElement) => Promise<Shown>;
  senses: (now: number) => Senses;
  className: string;
  meanwhile: ReactNode;
  opened: (face: Shown) => void;
  failed: (why: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const shown = useRef<Shown | null>(null);
  const [openedBy, setOpenedBy] = useState<typeof open | null>(null);
  const told = useRef({ opened, failed });
  told.current = { opened, failed };

  useEffect(() => {
    let gone = false;
    void open(box.current!).then(
      (face) => {
        if (gone) return face.dispose();
        shown.current = face;
        setOpenedBy(() => open);
        told.current.opened(face);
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

  const ready = openedBy === open;
  return (
    <>
      {!ready && meanwhile}
      <div ref={box} className={`face face-model ${className}${ready ? "" : " face-opening"}`} aria-hidden="true" />
    </>
  );
}
