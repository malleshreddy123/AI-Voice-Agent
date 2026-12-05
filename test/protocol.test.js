import test from 'node:test';
import assert from 'node:assert/strict';
import { chunkPcm, clearMessage, formatProblem, mediaMessage, parseMessage } from '../src/protocol.js';

const start = (format = { encoding: 'audio/x-raw', sample_rate: '8000', bit_rate: '16' }) =>
  JSON.stringify({ event: 'start', stream_sid: 'MZ1', start: { stream_sid: 'MZ1', call_sid: 'CA1', media_format: format } });

test('reads Exotel start, media, dtmf, mark and stop messages', () => {
  assert.deepEqual(parseMessage(start()), { type: 'start', streamSid: 'MZ1', callSid: 'CA1', format: { encoding: 'audio/x-raw', sampleRate: 8000, bitRate: 16 } });
  const audio = Buffer.alloc(3200, 7);
  assert.deepEqual(parseMessage(JSON.stringify({ event: 'media', media: { payload: audio.toString('base64') } })), { type: 'media', audio });
  assert.deepEqual(parseMessage('{"event":"dtmf","dtmf":{"digit":"5"}}'), { type: 'dtmf', digit: '5' });
  assert.deepEqual(parseMessage('{"event":"mark","mark":{"name":"greeting"}}'), { type: 'mark', name: 'greeting' });
  assert.deepEqual(parseMessage('{"event":"stop","stop":{"reason":"callended"}}'), { type: 'stop', reason: 'callended' });
});
test('rejects malformed or unknown messages', () => {
  for (const bad of ['not json', '[]', '{"event":"media"}', '{"event":"start","start":{}}', '{"event":"dtmf","dtmf":{"digit":"55"}}', '{"event":"surprise"}'])
    assert.equal(parseMessage(bad), null);
});
test('accepts only 16-bit raw audio at the rate the CRM expects', () => {
  const ok = { encoding: 'audio/x-raw', sampleRate: 8000, bitRate: 16 };
  assert.equal(formatProblem(ok, 8000), null);
  assert.equal(formatProblem({ ...ok, sampleRate: 16000 }, 16000), null);
  assert.match(formatProblem({ ...ok, sampleRate: 16000 }, 8000), /16000 Hz but the CRM expects 8000 Hz/);
  assert.match(formatProblem({ ...ok, encoding: 'audio/mulaw' }, 8000), /encoding/);
  assert.match(formatProblem({ ...ok, bitRate: 8 }, 8000), /bit depth/);
  assert.match(formatProblem(ok, 44100), /unsupported/);
});
test('outgoing speech is cut into 3.2 KB pieces in multiples of 320 bytes', () => {
  const chunks = chunkPcm(Buffer.alloc(7000, 1), 8000);
  assert.deepEqual(chunks.map(c => c.length), [3200, 3200, 640]);
  assert.ok(chunks.every(c => c.length % 320 === 0));
  assert.equal(chunks[2].subarray(600).every(b => b === 0), true); // padded with silence
  assert.deepEqual(chunkPcm(Buffer.alloc(6400), 16000).map(c => c.length), [6400]);
  assert.deepEqual(chunkPcm(Buffer.alloc(0), 8000), []);
});
test('outgoing messages carry the stream id', () => {
  assert.deepEqual(JSON.parse(mediaMessage('MZ1', Buffer.from([1, 2]))), { event: 'media', stream_sid: 'MZ1', media: { payload: 'AQI=' } });
  assert.deepEqual(JSON.parse(clearMessage('MZ1')), { event: 'clear', stream_sid: 'MZ1' });
});
