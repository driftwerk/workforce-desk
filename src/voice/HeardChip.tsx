import { useEffect, useState } from "react";
import { CHIP_MS, chip } from "./heard";
import { useVoiceStore } from "./store";

/** Who Only my voice just heard, for `CHIP_MS` after it did: what the chip
 *  says, or null. */
export const useHeardChip = (): ReturnType<typeof chip> | null => {
  const heard = useVoiceStore((s) => s.heard);
  const [now, setNow] = useState<typeof heard>(null);
  useEffect(() => {
    if (!heard) return;
    setNow(heard);
    const t = setTimeout(() => setNow(null), CHIP_MS);
    return () => clearTimeout(t);
  }, [heard]);
  return now ? chip(now.who) : null;
};

/** A short-lived chip saying who Only my voice just heard: "Heard you" or
 *  "Ignored someone". Screen readers get it through a polite live region,
 *  which stays in place while the chip comes and goes (`announce` false
 *  leaves that to a region the page has already). */
export function HeardChip({ announce = true }: { announce?: boolean }) {
  const shown = useHeardChip();
  return (
    <>
      {shown && (
        <span className={`voice-chip voice-chip-${shown.tone}`} aria-hidden="true">
          {shown.text}
        </span>
      )}
      {announce && (
        <span className="sr-only" role="status" aria-live="polite">
          {shown?.text ?? ""}
        </span>
      )}
    </>
  );
}
