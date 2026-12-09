import test from 'node:test';
import assert from 'node:assert/strict';
import { createVad } from '../src/vad.js';
import { conversationEngine } from '../src/engine.js';

const RATE = 8000;
/** A steady voice-like tone (ms long) and plain line silence. */
const tone = (ms, amp = 8000) => { const b = Buffer.alloc((RATE * ms / 1000) * 2); for (let i = 0; i < b.length / 2; i++) b.writeInt16LE(Math.round(amp * Math.sin(i * 0.5)), i * 2); return b; };
const hush = ms => Buffer.alloc((RATE * ms / 1000) * 2);
const clip = ms => hush(ms).toString('base64'); // stands in for the AI employee's spoken reply
const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (check, what) => { for (let i = 0; i < 300 && !check(); i++) await wait(5); assert.ok(check(), `${what} not reached`); };
const quiet = { log() {}, error() {} };

/** Stands in for the CRM and for the phone line. `answers` decides what the CRM says to each step. */
function setup(answers = {}, config = {}) {
  const asked = [], line = { spoken: [], interrupts: 0, hungUp: null };
  const crm = {
    talk: async (ticket, action, extra = {}) => {
      asked.push({ ticket, action, ...extra });
      const a = answers[action];
      const r = typeof a === 'function' ? await a(extra, asked.filter(x => x.action === action).length) : a;
      return r ?? { ok: true, status: 200, data: { say: action, audio: clip(60), end_call: false } };
    },
  };
  const voice = { speak: pcm => { if (line.hungUp) return false; line.spoken.push(pcm.length); return true; }, interrupt: () => { line.interrupts++; }, hangUp: reason => { line.hungUp ??= reason; engine?.onEnd(reason); } };
  let engine = null;
  const create = conversationEngine({ crm, log: quiet, config: { quietMs: 120, playTailMs: 5, retryMs: 5, ...config } });
  return { asked, line, create, start: async (ticket = 'T1') => (engine = await create({ ticket, sessionId: 's1', sampleRate: RATE }, voice)), of: action => asked.filter(x => x.action === action) };
}

test('speech is recognised only when it lasts; clicks and the AI employee\'s own echo are ignored', () => {
  const vad = createVad(RATE);
  assert.deepEqual(vad.push(Buffer.concat([hush(200), tone(60), hush(1000)])), [], 'a click is not speech');
  const heard = vad.push(Buffer.concat([tone(500), hush(900)]));
  assert.deepEqual(heard.map(h => h.type), ['speech', 'utterance']);
  assert.ok(heard[1].pcm.length >= tone(500).length && heard[1].pcm.length % 2 === 0, 'the whole sentence is handed over');
  vad.guard(true);
  assert.deepEqual(vad.push(Buffer.concat([tone(500, 1000), hush(900)])), [], 'a faint echo while the AI speaks is ignored');
  vad.guard(false);
  assert.equal(vad.push(Buffer.concat([tone(500, 1000), hush(900)])).length, 2, 'the same sound counts once the AI is quiet');
});

test('very long speech is handed over in pieces of at most 15 seconds', () => {
  const heard = createVad(RATE).push(tone(16_000)).filter(h => h.type === 'utterance');
  assert.equal(heard.length, 1);
  assert.equal(heard[0].pcm.length, RATE * 2 * 15);
});

test('the call opens with the greeting, then each thing the customer says gets one answer', async () => {
  const c = setup();
  const engine = await c.start();
  assert.deepEqual(c.asked.map(a => a.action), ['greet']);
  assert.equal(c.line.spoken.length, 1, 'the greeting is played');
  await wait(90); // greeting finished
  engine.onAudio(Buffer.concat([tone(400), hush(800)]));
  await until(() => c.line.spoken.length === 2, 'answer');
  const turn = c.of('turn')[0];
  assert.equal(turn.ticket, 'T1');
  assert.ok(Buffer.from(turn.audio, 'base64').length >= tone(400).length);
  assert.equal(turn.interrupted, false);
  assert.equal(engine.stats().turns, 1);
  engine.onEnd('test');
});

test('a call whose greeting the CRM refuses never starts', async () => {
  const c = setup({ greet: { ok: false, status: 403, data: {} } });
  await assert.rejects(c.start(), /refused the greeting/);
  assert.equal(c.line.spoken.length, 0);
});

test('talking over the AI employee stops its voice at once and the CRM is told', async () => {
  const c = setup({ greet: { ok: true, status: 200, data: { say: 'hello', audio: clip(3000), end_call: false } } });
  const engine = await c.start();
  engine.onAudio(tone(400));
  assert.equal(c.line.interrupts, 1, 'the voice is cut off');
  engine.onAudio(hush(800));
  await until(() => c.of('turn').length === 1, 'turn');
  assert.equal(c.of('turn')[0].interrupted, true);
  assert.equal(engine.stats().interruptions, 1);
  engine.onEnd('test');
});

test('an answer the customer talked through is dropped unplayed and reported as unheard', async () => {
  let release;
  const c = setup({ turn: (extra, n) => n === 1 ? new Promise(r => { release = () => r({ ok: true, status: 200, data: { say: 'late', audio: clip(60), end_call: false } }); }) : undefined });
  const engine = await c.start();
  await wait(90);
  engine.onAudio(Buffer.concat([tone(400), hush(800)]));
  await until(() => release, 'first turn');
  engine.onAudio(Buffer.concat([tone(400), hush(800)])); // the customer carries on while the answer is prepared
  release();
  await until(() => c.of('turn').length === 2, 'second turn');
  assert.equal(c.of('turn')[1].unheard, true);
  await until(() => c.line.spoken.length === 2, 'second answer');
  assert.equal(engine.stats().unheard_replies, 1);
  engine.onEnd('test');
});

test('a quiet line is checked once, then the call ends politely', async () => {
  const c = setup({ silence: ({ count }) => ({ ok: true, status: 200, data: { say: 'hello?', audio: clip(40), end_call: count >= 2 } }) });
  await c.start();
  await until(() => c.line.hungUp, 'hang up');
  assert.deepEqual(c.of('silence').map(s => s.count), [1, 2]);
  assert.equal(c.line.hungUp, 'conversation_finished');
  assert.equal(c.line.spoken.length, 3, 'greeting, one check and the goodbye were all played');
});

test('a goodbye is played to the end, then the call is hung up', async () => {
  const c = setup({ turn: { ok: true, status: 200, data: { say: 'bye', audio: clip(300), end_call: true } } });
  const engine = await c.start();
  await wait(90);
  engine.onAudio(Buffer.concat([tone(400), hush(800)]));
  await until(() => c.line.spoken.length === 2, 'goodbye');
  engine.onAudio(tone(400));
  assert.equal(c.line.interrupts, 0, 'a goodbye is not cut off');
  assert.equal(c.line.hungUp, null);
  await until(() => c.line.hungUp, 'hang up');
  assert.equal(c.line.hungUp, 'conversation_finished');
});

test('when the CRM can no longer answer (credits, live calling switched off) the call ends instead of staying silent', async () => {
  for (const status of [402, 403]) {
    const c = setup({ turn: { ok: false, status, data: {} } });
    const engine = await c.start();
    await wait(90);
    engine.onAudio(Buffer.concat([tone(400), hush(800)]));
    await until(() => c.line.hungUp, 'hang up');
    assert.equal(c.line.hungUp, 'conversation_failed');
    assert.equal(c.of('turn').length, 1, 'not retried');
  }
});

test('one passing failure is forgiven; a second in a row ends the call', async () => {
  const c = setup({ turn: { ok: false, status: 502, data: {} } });
  const engine = await c.start();
  await wait(90);
  engine.onAudio(Buffer.concat([tone(400), hush(800)]));
  await until(() => c.of('turn').length === 1, 'turn');
  await wait(20);
  assert.equal(c.line.hungUp, null);
  engine.onAudio(Buffer.concat([tone(400), hush(800)]));
  await until(() => c.line.hungUp, 'hang up');
  assert.equal(c.line.hungUp, 'conversation_failed');
});

test('call notes are requested once when the call ends, and tried again if the CRM stumbles', async () => {
  const c = setup({ finish: (extra, n) => n === 1 ? { ok: false, status: 500, data: {} } : { ok: true, status: 200, data: {} } });
  const engine = await c.start();
  engine.onEnd('exotel_stop');
  engine.onEnd('disconnected');
  await c.create.settle();
  assert.deepEqual(c.of('finish').map(f => f.reason), ['exotel_stop', 'exotel_stop']);
  await wait(150);
  assert.equal(c.of('silence').length, 0, 'nothing is said after the call has ended');
});

test('two calls keep separate conversations', async () => {
  const c = setup();
  const voiceB = { spoken: 0, speak() { this.spoken++; return true; }, interrupt() {}, hangUp() {} };
  const a = await c.start('T-A');
  const b = await c.create({ ticket: 'T-B', sessionId: 's2', sampleRate: RATE }, voiceB);
  await wait(90);
  a.onAudio(Buffer.concat([tone(400), hush(800)]));
  await until(() => c.of('turn').length === 1, 'turn');
  assert.equal(c.of('turn')[0].ticket, 'T-A');
  assert.equal(b.stats().turns, 0);
  assert.equal(voiceB.spoken, 1, 'call B heard only its own greeting');
  a.onEnd('test'); b.onEnd('test');
  await c.create.settle();
});
