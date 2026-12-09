import { useEffect, useState } from "react";

/** How long is left of a recording of `seconds`, counted from when it shows. */
export function Countdown({ seconds }: { seconds: number }) {
  const [gone, setGone] = useState(0);
  useEffect(() => {
    const from = Date.now();
    const t = setInterval(
      () => setGone(Math.min(seconds, (Date.now() - from) / 1000)),
      250,
    );
    return () => clearInterval(t);
  }, [seconds]);
  const left = Math.ceil(seconds - gone);
  return (
    <span className="enrol-countdown">
      <span
        className="audio-meter"
        role="progressbar"
        aria-label="Recording"
        aria-valuemin={0}
        aria-valuemax={seconds}
        aria-valuenow={Math.floor(gone)}
        aria-valuetext={`${left} seconds left`}
      >
        <span
          className="audio-meter-fill"
          style={{ width: `${(gone / seconds) * 100}%` }}
        />
      </span>
      <span className="small muted">{left} seconds left</span>
    </span>
  );
}
