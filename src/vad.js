// Finds where the customer starts and stops speaking in raw 16-bit call audio. Pure: no timers, no network.
// Time is counted in 20 ms pieces of the audio itself, so a slow or bursty connection cannot confuse it.
export function createVad(sampleRate, o = {}) {
  const frameBytes = (sampleRate / 50) * 2;
  const minLevel = o.minLevel ?? 500;      // quietest sound treated as a voice
  const startFrames = o.startFrames ?? 12; // 240 ms of voice before it counts as speech (coughs and clicks are shorter)
  const endFrames = o.endFrames ?? 35;     // 700 ms of quiet ends what the customer was saying
  const dropFrames = o.dropFrames ?? 15;   // a sound that stops within 300 ms without becoming speech is dropped
  const maxFrames = o.maxFrames ?? 750;    // 15 s: longer speech is handed over in pieces
  const preRoll = 10, keepTail = 8;
  let carry = Buffer.alloc(0), floor = 150, guard = 1;
  let run = 0, started = false, confirmed = false, voiced = 0, quiet = 0, frames = [], recent = [];

  const level = f => { let sum = 0; for (let i = 0; i + 1 < f.length; i += 2) { const v = f.readInt16LE(i); sum += v * v; } return Math.sqrt(sum / (f.length / 2)); };
  const reset = () => { run = 0; started = false; confirmed = false; voiced = 0; quiet = 0; frames = []; recent = []; };
  function frame(f, out) {
    const now = level(f), loud = now > Math.max(minLevel, floor * 3) * guard;
    if (!started) {
      // The line's own background noise is learned only while nobody is speaking.
      if (!loud) floor = Math.min(1000, floor * 0.95 + now * 0.05);
      recent.push(f); if (recent.length > preRoll) recent.shift();
      run = loud ? run + 1 : Math.max(0, run - 1);
      if (run >= 3) { started = true; frames = recent; recent = []; voiced = run; quiet = 0; }
      return;
    }
    frames.push(f);
    if (loud) { voiced++; quiet = 0; } else quiet++;
    if (!confirmed && voiced >= startFrames) { confirmed = true; out.push({ type: 'speech' }); }
    if (!confirmed && quiet >= dropFrames) return reset();
    if (confirmed && (quiet >= endFrames || frames.length >= maxFrames)) {
      out.push({ type: 'utterance', pcm: Buffer.concat(frames.slice(0, frames.length - Math.max(0, quiet - keepTail))) });
      reset();
    }
  }
  return {
    /** Feeds call audio in any chunk size. Returns `speech` when the customer has clearly started and `utterance` (with the audio) when they stop. */
    push(pcm) {
      const out = [];
      carry = carry.length ? Buffer.concat([carry, pcm]) : pcm;
      while (carry.length >= frameBytes) { frame(carry.subarray(0, frameBytes), out); carry = carry.subarray(frameBytes); }
      return out;
    },
    /** While the AI employee is talking, only a clearly louder voice counts, so its own echo on the line is not mistaken for the customer. */
    guard(on) { guard = on ? 2 : 1; },
    get speaking() { return confirmed; },
  };
}
