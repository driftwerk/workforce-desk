import { useEffect, useId, useState } from "react";
import { agentKey, type Agent } from "../chat/types";
import { useSettings } from "../settings/store";
import { voiceEngine } from "../voice/engines";
import { asSpeed, FASTEST, GRID, PRESETS, SLOWEST, speedLabel } from "../voice/speed";
import { setSpeed } from "../voice/useVoice";

/** How fast `agent` speaks its replies (`speed`): a preset, or anywhere
 *  between on the slider, kept when it's let go. The agent changes it too,
 *  when asked. */
export function VoiceSpeed({ agent, speed }: { agent: Agent; speed: number }) {
  const key = agentKey(agent);
  const engine = voiceEngine(useSettings((s) => s.voiceEngine));
  const [sliding, setSliding] = useState(speed);
  const id = useId();
  useEffect(() => setSliding(speed), [speed]);
  const commit = () => {
    if (sliding !== speed) setSpeed(key, sliding);
  };
  return (
    <div className="ability-row voice-speed">
      <div className="ability-text">
        <b>
          <label htmlFor={id}>Speaking speed</label> <span className="faint">· {speedLabel(sliding)}</span>
        </b>
        <span className="ability-sub">
          How fast {agent.name} speaks. Ask {agent.name} to speak slower or faster, in any language, and it changes here too.
          {engine.cloud && ` ${engine.label} speaks the answers it relays at its own pace: this is for what Desk reads aloud.`}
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
