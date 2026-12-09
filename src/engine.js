import { createVad } from './vad.js';

// Answers the CRM gives that will not improve by trying again (out of credits, live calling switched off, call no longer live).
const FATAL = new Set([401, 402, 403, 404, 409, 503]);

/**
 * The AI employee's side of a call. This service only decides *when* to listen and when to speak; *what* is said comes from the CRM,
 * which hears the customer's audio, answers from the AI employee's own setup and records every line.
 * Each call gets its own closure, so two calls can never share state.
 */
export function conversationEngine({ crm, config = {}, log = console }) {
  const quietMs = config.quietMs ?? 8000, tailMs = config.playTailMs ?? 250, retryMs = config.retryMs ?? 2000;
  const pending = new Set();

  async function createEngine(context, voice) {
    const { ticket, sampleRate } = context;
    const vad = createVad(sampleRate), maxBytes = sampleRate * 2 * 25;
    const counts = { turns: 0, interruptions: 0, unheard_replies: 0 };
    // speaking: the AI employee's voice is playing. listening: waiting for the customer. thinking: waiting for the CRM's answer.
    let state = 'thinking', ended = false, closing = false, interrupted = false, unheard = false, silences = 0, failures = 0;
    let playTimer = null, quietTimer = null, queued = [];

    function listenNow() {
      state = 'listening'; vad.guard(false);
      clearTimeout(quietTimer); quietTimer = setTimeout(() => void onQuiet().catch(crash), quietMs);
    }
    function play(reply) {
      const pcm = Buffer.from(typeof reply.audio === 'string' ? reply.audio : '', 'base64');
      if (!pcm.length || !voice.speak(pcm)) { if (!ended) voice.hangUp('speech_failed'); return; }
      state = 'speaking'; closing = reply.end_call === true; vad.guard(true); clearTimeout(quietTimer);
      // Exotel plays audio at normal speed, so the line is free again once the clip's own length has passed.
      playTimer = setTimeout(() => { if (ended) return; if (closing) voice.hangUp('conversation_finished'); else listenNow(); }, (pcm.length / (sampleRate * 2)) * 1000 + tailMs);
    }
    /** Carries on after a turn: speech that arrived while waiting is answered next; otherwise the line is listened to. */
    function next() {
      if (!queued.length) return listenNow();
      const pcm = Buffer.concat(queued); queued = [];
      void takeTurn(pcm.subarray(0, maxBytes)).catch(crash);
    }
    const stale = () => queued.length > 0 || vad.speaking;
    async function takeTurn(pcm) {
      state = 'thinking'; clearTimeout(quietTimer); counts.turns++;
      const flags = { interrupted, unheard }; interrupted = unheard = false;
      const r = await crm.talk(ticket, 'turn', { audio: pcm.toString('base64'), ...flags });
      if (ended) return;
      if (!r.ok) {
        if (FATAL.has(r.status) || ++failures >= 2) return voice.hangUp('conversation_failed');
        return next();
      }
      failures = 0;
      if (!r.data.say) return next(); // nothing intelligible was said
      // The customer kept talking while the answer was prepared: it is dropped unplayed, and the CRM is told they never heard it.
      if (stale()) { counts.unheard_replies++; unheard = true; return next(); }
      play(r.data);
    }
    async function onQuiet() {
      if (ended || state !== 'listening') return;
      if (vad.speaking) return listenNow();
      state = 'thinking';
      const r = await crm.talk(ticket, 'silence', { count: ++silences });
      if (ended) return;
      if (!r.ok) return voice.hangUp('conversation_failed');
      if (stale()) { unheard = true; return next(); }
      play(r.data);
    }
    function crash(e) { log.error(`[call ${context.sessionId}] conversation failed:`, e instanceof Error ? e.message : e); if (!ended) voice.hangUp('engine_failed'); }
    /** Asks the CRM to write the call notes. Tried twice, because the notes matter more than a tidy shutdown. */
    async function writeNotes(reason) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const r = await crm.talk(ticket, 'finish', { reason: String(reason).slice(0, 100) }, 60_000);
        if (r.ok || (r.status > 0 && r.status < 500)) return;
        await new Promise(resolve => setTimeout(resolve, retryMs));
      }
      log.error(`[call ${context.sessionId}] call notes could not be saved`);
    }

    const engine = {
      onAudio(pcm) {
        for (const heard of vad.push(pcm)) {
          if (heard.type === 'speech') {
            clearTimeout(quietTimer);
            // The customer talks over the AI employee: stop its voice at once. A goodbye is allowed to finish.
            if (state === 'speaking' && !closing) {
              clearTimeout(playTimer); voice.interrupt();
              counts.interruptions++; interrupted = true; state = 'listening'; vad.guard(false);
            }
          } else if (heard.type === 'utterance') {
            silences = 0;
            if (state === 'thinking') queued.push(heard.pcm);
            else if (state === 'listening') void takeTurn(heard.pcm).catch(crash);
          }
        }
      },
      onEnd(reason) {
        if (ended) return;
        ended = true; clearTimeout(playTimer); clearTimeout(quietTimer);
        const notes = writeNotes(reason).catch(() => {});
        pending.add(notes); void notes.finally(() => pending.delete(notes));
      },
      stats: () => ({ ...counts }),
    };

    const greeting = await crm.talk(ticket, 'greet');
    if (!greeting.ok) throw new Error(`the CRM refused the greeting (status ${greeting.status})`);
    play(greeting.data);
    return engine;
  }
  /** Resolves once every ended call's notes have been handed to the CRM; used when the service shuts down. */
  createEngine.settle = () => Promise.allSettled([...pending]);
  return createEngine;
}
