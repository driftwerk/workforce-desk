import catalogue from "../../src/voice/cases/catalogue.json";
import type { AgentHearing, AgentVoice, CustomVoice, Lookup, Provider, Voice, Voices } from "../src/voices";
import type { Reply } from "./native";

export const FISH = "fish_audio";
/** The id of a voice that Fish Audio has, though nobody added it. */
export const LIGHTHOUSE = "0123456789abcdef0123456789abcdef";

/** Half a second in which nothing is heard, as a WAV file. */
export const silence = (): Uint8Array => {
  const [rate, count] = [8_000, 4_000];
  const wav = new DataView(new ArrayBuffer(44 + count * 2));
  const tag = (at: number, name: string) => [...name].forEach((c, i) => wav.setUint8(at + i, c.charCodeAt(0)));
  tag(0, "RIFF");
  wav.setUint32(4, 36 + count * 2, true);
  tag(8, "WAVEfmt ");
  wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true);
  wav.setUint16(22, 1, true);
  wav.setUint32(24, rate, true);
  wav.setUint32(28, rate * 2, true);
  wav.setUint16(32, 2, true);
  wav.setUint16(34, 16, true);
  tag(36, "data");
  wav.setUint32(40, count * 2, true);
  return new Uint8Array(wav.buffer);
};

const refused = (status: number, code: string, error: string): Reply => ({ status, body: { error, code } });

/** The voices of a computer, as its hub keeps them for its phones. */
export class HubVoices {
  movedOver = true;
  default: Voice | null = { provider: FISH, model: "s2.1-pro", voice: "802e3bc2b27e49c2995d23ef70e6ac89" };
  agents: AgentVoice[] = [];
  custom: CustomVoice[] = [];
  /** What agents are heard in, and whether there is a key to hear learners
   *  with; an older Desk says neither. */
  hearing: AgentHearing[] | undefined = [];
  hears = false;
  /** The providers there is a key for. */
  readonly keys = new Set([FISH]);
  /** What a provider says of an id, by the id. */
  readonly known = new Map<string, Lookup>([[LIGHTHOUSE, { state: "found", name: "Lighthouse keeper", description: "Low and unhurried" }]]);
  /** What the next samples come to, in place of a sound. */
  readonly refusals: Reply[] = [];

  shown(): Voices {
    const providers = (catalogue as Omit<Provider, "hasKey">[]).map((p) => ({ ...p, hasKey: this.keys.has(p.id) }));
    return { movedOver: this.movedOver, default: this.default, agents: this.agents, custom: this.custom, providers, ...(this.hearing && { hearing: this.hearing, hears: this.hears }) };
  }

  private lookup({ provider, id }: { provider: string; id: string }): Lookup {
    return this.keys.has(provider) ? (this.known.get(id) ?? { state: "not-found" }) : { state: "no-key" };
  }

  /** What `route` answers under `/api/desk/voices`, and whether it changed
   *  what is kept. */
  answer(route: string, body: unknown): { reply: Reply; changed: boolean } {
    const says = (reply: Reply, changed = false) => ({ reply, changed });
    if (route !== "GET" && !this.movedOver) return says(refused(409, "not_moved", "Open Desk on your computer once."));
    switch (route) {
      case "GET":
        return says({ status: 200, body: this.shown() });
      case "PUT /agent": {
        const kept = body as AgentVoice;
        this.agents = [...this.agents.filter((a) => a.place !== kept.place || a.agent !== kept.agent), kept];
        return says({ status: 200, body: kept }, true);
      }
      case "PUT /default":
        this.default = body as Voice;
        return says({ status: 200, body }, true);
      case "POST /lookup":
        return says({ status: 200, body: this.lookup(body as { provider: string; id: string }) });
      case "POST /custom": {
        const { provider, id, name } = body as { provider: string; id: string; name: string };
        const found = this.lookup({ provider, id });
        if (found.state !== "found") return says({ status: 200, body: found });
        const named = { ...found, name: name || found.name };
        this.custom = [...this.custom.filter((c) => c.id !== id), { provider, id, name: named.name, description: found.description }];
        return says({ status: 200, body: named }, true);
      }
      case "POST /custom/remove": {
        const { provider, id } = body as CustomVoice;
        this.custom = this.custom.filter((c) => c.provider !== provider || c.id !== id);
        return says({ status: 204 }, true);
      }
      case "POST /sample":
        return says(this.refusals.shift() ?? { status: 200, sound: silence() });
      default:
        return says(refused(404, "missing", "There is no such thing here."));
    }
  }
}
