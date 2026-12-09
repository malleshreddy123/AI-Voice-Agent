import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import WebSocket from 'ws';
import { createGateway } from '../src/server.js';

const quiet = { log() {}, error() {} };
const config = { port: 0, publicHost: '', streamKey: '', maxSessions: 2, startTimeoutMs: 300, idleTimeoutMs: 300, maxCallMs: 5000 };
const TICKET = 'ticket-'.padEnd(30, 'a');
/** Stands in for the CRM: knows two calls, each with its own AI employee. */
function fakeCrm(overrides = {}) {
  const events = [];
  const calls = { CA1: { session_id: 's1', agent_id: 'agent-A', sample_rate: 8000 }, CA2: { session_id: 's2', agent_id: 'agent-B', sample_rate: 8000 } };
  return {
    events,
    ping: async () => ({ ok: true, status: 200, data: {} }),
    resolve: async sid => calls[sid] ? { ok: true, status: 200, data: { ticket: TICKET + sid, sample_rate: 8000 } } : { ok: false, status: 404, data: {} },
    start: async (ticket, sid) => calls[sid] && ticket === TICKET + sid
      ? { ok: true, status: 200, data: { ...calls[sid], agent: { name: calls[sid].agent_id }, lead: { name: 'Ravi' }, project: { name: 'P' } } }
      : { ok: false, status: 403, data: {} },
    event: async (ticket, type, payload) => { events.push({ ticket, type, ...payload }); },
    ...overrides,
  };
}
/** Repeats what the customer says, to exercise the audio path without any AI. */
const echoEngine = seen => (context, voice) => {
  seen.push(context);
  return { onAudio: pcm => voice.speak(pcm), onDtmf: () => voice.interrupt(), onEnd() {} };
};
async function gatewayWith(options) {
  const gateway = createGateway({ config, log: quiet, ...options });
  const port = await gateway.listen(0);
  return { gateway, port, http: `http://127.0.0.1:${port}`, ws: sid => new WebSocket(`ws://127.0.0.1:${port}/stream?ticket=${TICKET}${sid}`) };
}
const startMsg = (sid, rate = '8000') => JSON.stringify({ event: 'start', stream_sid: `MZ-${sid}`, start: { stream_sid: `MZ-${sid}`, call_sid: sid, media_format: { encoding: 'audio/x-raw', sample_rate: rate, bit_rate: '16' } } });
const media = fill => JSON.stringify({ event: 'media', media: { payload: Buffer.alloc(3200, fill).toString('base64') } });
const collect = ws => { const got = []; ws.on('message', d => got.push(JSON.parse(d.toString()))); return got; };
const until = async (check, what = 'condition') => { for (let i = 0; i < 200 && !check(); i++) await new Promise(r => setTimeout(r, 10)); assert.ok(check(), what + ' not reached'); };

test('health reports the CRM link and that no conversation engine is attached', async () => {
  const g = await gatewayWith({ crm: fakeCrm() });
  assert.deepEqual(await (await fetch(`${g.http}/health`)).json(), { ok: true, crm: 'ok', live_calls: 0, conversation_engine: false });
  await g.gateway.close();
});
test('health shows the conversation engine once it is switched on', async () => {
  const g = await gatewayWith({ crm: fakeCrm(), config: { ...config, conversationEngine: true } });
  assert.equal((await (await fetch(`${g.http}/health`)).json()).conversation_engine, true);
  await g.gateway.close();
});
test('Exotel is given an audio address only for a call the CRM knows', async () => {
  const g = await gatewayWith({ crm: fakeCrm() });
  const known = await fetch(`${g.http}/exotel/resolve?CallSid=CA1&CallFrom=0741`);
  assert.equal(known.status, 200);
  assert.match((await known.json()).url, /^wss:\/\/127\.0\.0\.1:\d+\/stream\?ticket=.+CA1&sample-rate=8000$/);
  assert.equal((await fetch(`${g.http}/exotel/resolve?CallSid=CA999`)).status, 404);
  assert.equal((await fetch(`${g.http}/exotel/resolve`)).status, 403);
  await g.gateway.close();
});
test('with a stream key set, the address request must carry it', async () => {
  const g = await gatewayWith({ crm: fakeCrm(), config: { ...config, streamKey: 'k-123' } });
  assert.equal((await fetch(`${g.http}/exotel/resolve?CallSid=CA1`)).status, 403);
  assert.equal((await fetch(`${g.http}/exotel/resolve?key=k-123&CallSid=CA1`)).status, 200);
  await g.gateway.close();
});
test('a connection without a ticket is refused before any audio', async () => {
  const g = await gatewayWith({ crm: fakeCrm() });
  const ws = new WebSocket(`ws://127.0.0.1:${g.port}/stream`);
  const [error] = await once(ws, 'error');
  assert.match(error.message, /401/);
  await g.gateway.close();
});
test('a call the CRM refuses is closed and never reaches the conversation', async () => {
  const seen = [], crm = fakeCrm();
  const g = await gatewayWith({ crm, createEngine: echoEngine(seen) });
  const ws = new WebSocket(`ws://127.0.0.1:${g.port}/stream?ticket=${TICKET}CA1`);
  await once(ws, 'open');
  ws.send(startMsg('CA2')); // ticket for one call, audio for another
  await once(ws, 'close');
  assert.equal(seen.length, 0);
  assert.equal(crm.events.length, 0);
  await g.gateway.close();
});
test('with no conversation engine a verified call is ended at once, not left silent', async () => {
  const crm = fakeCrm(), g = await gatewayWith({ crm });
  const ws = g.ws('CA1');
  await once(ws, 'open');
  ws.send(startMsg('CA1'));
  await once(ws, 'close');
  assert.equal(crm.events[0].type, 'no_engine');
  await g.gateway.close();
});
test('audio at the wrong sample rate is refused and reported', async () => {
  const crm = fakeCrm(), g = await gatewayWith({ crm, createEngine: echoEngine([]) });
  const ws = g.ws('CA1');
  await once(ws, 'open');
  ws.send(startMsg('CA1', '16000'));
  await once(ws, 'close');
  assert.equal(crm.events[0].type, 'format_mismatch');
  assert.match(crm.events[0].detail, /16000 Hz/);
  await g.gateway.close();
});
test('two calls run side by side, each with its own AI employee and its own audio', async () => {
  const seen = [], crm = fakeCrm(), g = await gatewayWith({ crm, createEngine: echoEngine(seen) });
  const a = g.ws('CA1'), b = g.ws('CA2');
  const gotA = collect(a), gotB = collect(b);
  await Promise.all([once(a, 'open'), once(b, 'open')]);
  a.send(startMsg('CA1')); b.send(startMsg('CA2'));
  await until(() => seen.length === 2, 'both started');
  await new Promise(r => setTimeout(r, 50)); // audio that arrives before a call is verified is ignored by design
  a.send(media(1)); b.send(media(2)); a.send(media(1));
  await until(() => gotA.length === 2 && gotB.length === 1, 'echo ' + gotA.length + '/' + gotB.length);
  assert.deepEqual(seen.map(c => c.agentId).sort(), ['agent-A', 'agent-B']);
  assert.ok(gotA.every(m => m.event === 'media' && m.stream_sid === 'MZ-CA1' && Buffer.from(m.media.payload, 'base64').every(x => x === 1)));
  assert.ok(gotB.every(m => m.stream_sid === 'MZ-CA2' && Buffer.from(m.media.payload, 'base64').every(x => x === 2)));
  // The customer interrupts on call A only.
  a.send('{"event":"dtmf","dtmf":{"digit":"1"}}');
  await until(() => gotA.some(m => m.event === 'clear'));
  assert.equal(gotB.some(m => m.event === 'clear'), false);
  // Call A hangs up; call B carries on.
  a.send('{"event":"stop","stop":{"reason":"callended"}}');
  await once(a, 'close');
  b.send(media(2));
  await until(() => gotB.length === 2);
  const endedA = crm.events.find(e => e.type === 'stream_ended');
  assert.equal(endedA.ticket, TICKET + 'CA1');
  assert.equal(endedA.frames_in, 2);
  assert.equal(endedA.frames_out, 2);
  b.terminate();
  await until(() => crm.events.filter(e => e.type === 'stream_ended').length === 2);
  assert.equal(g.gateway.sessions.size, 0);
  await g.gateway.close();
});
test('a silent line and a connection that never starts both time out', async () => {
  const crm = fakeCrm(), g = await gatewayWith({ crm, createEngine: echoEngine([]) });
  const silent = g.ws('CA1'), idle = g.ws('CA2');
  await Promise.all([once(silent, 'open'), once(idle, 'open')]);
  silent.send(startMsg('CA1'));
  await Promise.all([once(silent, 'close'), once(idle, 'close')]);
  assert.deepEqual(crm.events.map(e => [e.type, e.reason]), [['stream_timeout', 'no_audio']]); // the unverified one leaves no CRM trace
  await g.gateway.close();
});
test('a crashing conversation engine ends only its own call, and extra calls beyond the limit are refused', async () => {
  const crm = fakeCrm();
  const g = await gatewayWith({ crm, createEngine: () => ({ onAudio() { throw new Error('boom'); } }) });
  const a = g.ws('CA1'), b = g.ws('CA2');
  await Promise.all([once(a, 'open'), once(b, 'open')]);
  const c = g.ws('CA1');
  const [error] = await once(c, 'error');
  assert.match(error.message, /503/);
  a.send(startMsg('CA1'));
  await until(() => g.gateway.sessions.size === 2);
  await new Promise(r => setTimeout(r, 50));
  a.send(media(1));
  await once(a, 'close');
  assert.equal(crm.events[0].type, 'stream_error');
  assert.equal(b.readyState, WebSocket.OPEN);
  await g.gateway.close();
});
