/** How each provider writes a voice's ID. */
const ID_SHAPE: Record<string, RegExp> = {
  fish_audio: /^[0-9a-f]{32}$/i,
  elevenlabs: /^[A-Za-z0-9]{20}$/,
};

/** The voice ID in what was pasted: the ID itself, or a link to the voice
 *  on its provider's site (Fish Audio's `/m/<id>`, an ElevenLabs link with
 *  `voiceId=<id>` or the ID in its path). Null when there's none. */
export const voiceIdFrom = (pasted: string, provider: string): string | null => {
  const t = pasted.trim();
  const shape = ID_SHAPE[provider];
  if (!t) return null;
  if (shape?.test(t)) return t;
  const url = asLink(t);
  if (!url) return null;
  const query = url.searchParams.get("voiceId") ?? url.searchParams.get("voice_id");
  if (query && (!shape || shape.test(query))) return query;
  const parts = url.pathname.split("/").filter(Boolean);
  return parts.reverse().find((p) => (shape ? shape.test(p) : false)) ?? null;
};

/** What was pasted as a link, with or without its `https://`; null when it
 *  isn't one. */
const asLink = (t: string): URL | null => {
  if (/^https?:\/\//i.test(t) || /^[\w-]+(\.[\w-]+)+(\/|\?|$)/.test(t)) {
    try {
      return new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`);
    } catch {
      return null;
    }
  }
  return null;
};

/** A link pasted with no voice ID of `provider` in it. */
export const linkWithoutId = (pasted: string, provider: string): boolean => !!asLink(pasted.trim()) && !voiceIdFrom(pasted, provider);
