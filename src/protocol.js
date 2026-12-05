// Exotel AgentStream (Voicebot applet) message rules. Pure functions, no network.
export const SAMPLE_RATES = [8000, 16000, 24000];
/** Exotel wants audio in multiples of 320 bytes, at least 3.2 KB and at most 100 KB per message. */
export const FRAME_MULTIPLE = 320;
export const MAX_CHUNK_BYTES = 99_840;
export const chunkBytes = sampleRate => (sampleRate / 5) * 2; // Exotel's 3.2 KB minimum at 8 kHz, scaled with the sample rate

/** Reads one message from Exotel. Returns null for anything that is not a well-formed known event. */
export function parseMessage(raw) {
  let m;
  try { m = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8')); } catch { return null; }
  if (!m || typeof m !== 'object' || typeof m.event !== 'string') return null;
  switch (m.event) {
    case 'connected': return { type: 'connected' };
    case 'start': {
      const s = m.start && typeof m.start === 'object' ? m.start : {};
      const f = s.media_format && typeof s.media_format === 'object' ? s.media_format : {};
      const streamSid = s.stream_sid ?? m.stream_sid, callSid = s.call_sid;
      if (typeof streamSid !== 'string' || !streamSid || typeof callSid !== 'string' || !callSid) return null;
      return { type: 'start', streamSid, callSid, format: { encoding: String(f.encoding ?? ''), sampleRate: Number(f.sample_rate), bitRate: f.bit_rate === undefined ? null : Number(f.bit_rate) } };
    }
    case 'media': {
      const payload = m.media?.payload;
      if (typeof payload !== 'string' || !payload) return null;
      return { type: 'media', audio: Buffer.from(payload, 'base64') };
    }
    case 'dtmf': return typeof m.dtmf?.digit === 'string' && /^[0-9*#A-D]$/.test(m.dtmf.digit) ? { type: 'dtmf', digit: m.dtmf.digit } : null;
    case 'mark': return typeof m.mark?.name === 'string' ? { type: 'mark', name: m.mark.name } : null;
    case 'stop': return { type: 'stop', reason: typeof m.stop?.reason === 'string' ? m.stop.reason.slice(0, 100) : null };
    default: return null;
  }
}

/** Why the audio Exotel announced cannot be used, or null when it matches what the CRM expects. */
export function formatProblem(format, expectedRate) {
  if (!SAMPLE_RATES.includes(expectedRate)) return `The CRM asked for an unsupported sample rate (${expectedRate})`;
  if (!/raw|slin|l16|pcm/i.test(format.encoding)) return `Unexpected audio encoding "${format.encoding.slice(0, 40)}"`;
  if (format.bitRate !== null && format.bitRate !== 16) return `Unexpected bit depth ${format.bitRate}`;
  if (format.sampleRate !== expectedRate) return `Exotel is sending ${format.sampleRate} Hz but the CRM expects ${expectedRate} Hz`;
  return null;
}

/** Splits speech into short pieces Exotel accepts (small pieces also make interruptions take effect quickly); the last piece is padded with silence to a full multiple of 320 bytes. */
export function chunkPcm(pcm, sampleRate) {
  const size = chunkBytes(sampleRate), chunks = [];
  for (let at = 0; at < pcm.length; at += size) {
    let piece = pcm.subarray(at, Math.min(at + size, pcm.length));
    const padded = Math.ceil(piece.length / FRAME_MULTIPLE) * FRAME_MULTIPLE;
    if (padded !== piece.length) piece = Buffer.concat([piece, Buffer.alloc(padded - piece.length)]);
    chunks.push(piece);
  }
  return chunks;
}
export const mediaMessage = (streamSid, pcm) => JSON.stringify({ event: 'media', stream_sid: streamSid, media: { payload: pcm.toString('base64') } });
export const markMessage = (streamSid, name) => JSON.stringify({ event: 'mark', stream_sid: streamSid, mark: { name } });
/** Tells Exotel to drop speech it has not played yet, used when the customer starts talking over the AI employee. */
export const clearMessage = streamSid => JSON.stringify({ event: 'clear', stream_sid: streamSid });
