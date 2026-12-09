import { chunkPcm, clearMessage, formatProblem, markMessage, mediaMessage, parseMessage, MAX_CHUNK_BYTES } from './protocol.js';

/**
 * One customer call. Everything a call needs lives in this closure, so two calls can never share state.
 * `createEngine(context, voice)` supplies the AI employee's conversation (see engine.js).
 * With none attached a call that reaches the gateway is ended at once rather than left in silence.
 */
export function runSession({ ws, ticket, crm, config, createEngine, onDone, log = console }) {
  const stats = { framesIn: 0, bytesIn: 0, framesOut: 0, bytesOut: 0, bad: 0 };
  const began = Date.now();
  let streamSid = null, sessionId = null, sampleRate = 8000, engine = null, starting = false, ended = false, idle = null;
  const tag = () => `[call ${sessionId ?? 'unverified'}]`;

  const voice = {
    /** Sends speech to the customer. Returns false when the call has already ended. */
    speak(pcm, mark) {
      if (ended || !streamSid || ws.readyState !== ws.OPEN) return false;
      for (const piece of chunkPcm(pcm, sampleRate)) {
        if (piece.length > MAX_CHUNK_BYTES) continue;
        ws.send(mediaMessage(streamSid, piece));
        stats.framesOut++; stats.bytesOut += piece.length;
      }
      if (mark) ws.send(markMessage(streamSid, mark));
      return true;
    },
    /** Stops speech that was sent but not yet played (the customer interrupted). */
    interrupt() { if (!ended && streamSid && ws.readyState === ws.OPEN) ws.send(clearMessage(streamSid)); },
    hangUp(reason = 'engine_hangup') { finish(reason); },
  };

  function finish(reason, type = 'stream_ended', detail = {}) {
    if (ended) return;
    ended = true;
    clearTimeout(startTimer); clearTimeout(maxTimer); clearTimeout(idle);
    try { engine?.onEnd?.(reason); } catch (e) { log.error(tag(), 'engine end failed:', e instanceof Error ? e.message : e); }
    // Only a call the CRM has verified is reported on; unverified connections leave no trace in the CRM.
    if (sessionId) void crm.event(ticket, type, { reason, seconds: Math.round((Date.now() - began) / 1000), frames_in: stats.framesIn, frames_out: stats.framesOut, bad_messages: stats.bad, ...(engine?.stats?.() ?? {}), ...detail });
    log.log(tag(), `ended: ${reason}`);
    // Closing the stream hands the call back to the Exotel flow, which then hangs up.
    if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) ws.close(type === 'stream_ended' ? 1000 : 1011);
    onDone?.();
  }
  const startTimer = setTimeout(() => finish('no_start_event', 'stream_timeout'), config.startTimeoutMs);
  const maxTimer = setTimeout(() => finish('max_call_length'), config.maxCallMs);
  const touch = () => { clearTimeout(idle); idle = setTimeout(() => finish('no_audio', 'stream_timeout'), config.idleTimeoutMs); };

  async function onStart(msg) {
    if (starting || ended) return;
    starting = true;
    clearTimeout(startTimer);
    const r = await crm.start(ticket, msg.callSid, msg.streamSid);
    if (ended) return;
    if (!r.ok) { log.error(tag(), `CRM refused the call (status ${r.status})`); return finish('crm_refused'); }
    sessionId = r.data.session_id; streamSid = msg.streamSid; sampleRate = Number(r.data.sample_rate);
    const problem = formatProblem(msg.format, sampleRate);
    if (problem) return finish('format_mismatch', 'format_mismatch', { detail: problem.slice(0, 200) });
    // The ticket lets the conversation speak for this one call only; it is never logged.
    const context = { ticket, sessionId, agentId: r.data.agent_id, agent: r.data.agent, lead: r.data.lead, project: r.data.project, sampleRate };
    try { engine = createEngine ? await createEngine(context, voice) : null; }
    catch (e) { log.error(tag(), 'engine failed to start:', e instanceof Error ? e.message : e); return finish('engine_start_failed', 'stream_error'); }
    if (ended) return;
    if (!engine) return finish('no_engine', 'no_engine');
    log.log(tag(), `live at ${sampleRate} Hz for AI employee ${context.agentId}`);
    touch();
  }

  ws.on('message', data => {
    if (ended) return;
    const msg = parseMessage(data);
    if (!msg) { if (++stats.bad > 20) finish('too_many_bad_messages', 'stream_error'); return; }
    if (msg.type === 'start') return void onStart(msg).catch(e => { log.error(tag(), 'start failed:', e instanceof Error ? e.message : e); finish('start_failed', 'stream_error'); });
    if (msg.type === 'stop') return finish(msg.reason ? `exotel_stop:${msg.reason}` : 'exotel_stop');
    if (!engine) return; // Audio before the call is verified is ignored, never processed.
    try {
      if (msg.type === 'media') { stats.framesIn++; stats.bytesIn += msg.audio.length; touch(); engine.onAudio?.(msg.audio); }
      else if (msg.type === 'dtmf') { void crm.event(ticket, 'dtmf', { digit: msg.digit }); engine.onDtmf?.(msg.digit); }
      else if (msg.type === 'mark') engine.onMark?.(msg.name);
    } catch (e) { log.error(tag(), 'engine failed:', e instanceof Error ? e.message : e); finish('engine_failed', 'stream_error'); }
  });
  ws.on('close', () => finish('disconnected'));
  ws.on('error', e => { log.error(tag(), 'socket error:', e.message); finish('socket_error', 'stream_error'); });
  return { finish };
}
