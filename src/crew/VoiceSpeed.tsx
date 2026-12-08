import { useEffect, useId, useState } from "react";
import { agentKey, type Agent } from "../chat/types";
import { useSettings } from "../settings/store";
import { asSpeed, FASTEST, GRID, NORMAL, PRESETS, SLOWEST, speedLabel } from "../voice/speed";
import { setSpeed } from "../voice/useVoice";

/** How fast `agent` speaks its replies: a preset, or anywhere between on the
 *  slider, kept when it's let go. The agent changes it too, when asked. */
export function VoiceSpeed({ agent }: { agent: Agent }) {
  const key = agentKey(agent);
  const speed = useSettings((s) => s.voiceSpeeds[key] ?? NORMAL);
  const [sliding, setSliding] = useState(speed);
  const id = useId();
  useEffect(() => setSliding(speed), [speed]);
  const commit = () => {
    if (sliding !== speed) setSpeed(key, sliding);
  };
  return (
    <div className="ability-row voice-speed">
      <div className="ability-text">
        <label htmlFor={id}>
          <b>
            Speaking speed <span className="faint">· {speedLabel(sliding)}</span>
          </b>
        </label>
        <span className="ability-sub">
          How fast {agent.name} speaks. Ask {agent.name} to speak slower or faster, in any language, and it changes here too.
        </span>
        <div className="seg" role="radiogroup" aria-label="Speaking speed">
          {PRESETS.map((preset) => (
            <button key={preset} type="button" role="radio" aria-checked={sliding === preset} onClick={() => setSpeed(key, preset)}>
              {speedLabel(preset)}
            </button>
          ))}
        </div>
        <div className="range-row">
          <span className="small faint">Slower</span>
          <input
            id={id}
            type="range"
            min={SLOWEST}
            max={FASTEST}
            step={GRID}
            value={sliding}
            aria-valuetext={speedLabel(sliding)}
            onChange={(e) => setSliding(asSpeed(Number(e.target.value)))}
            onPointerUp={commit}
            onKeyUp={commit}
            onBlur={commit}
          />
          <span className="small faint">Faster</span>
        </div>
      </div>
    </div>
  );
}
