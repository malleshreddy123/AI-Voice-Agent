import http from 'node:http';
import { timingSafeEqual, createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { loadConfig } from './config.js';
import { createCrm } from './crm.js';
import { runSession } from './session.js';
import { conversationEngine } from './engine.js';

const same = (a, b) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
const send = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };

export function createGateway({ config = loadConfig(), crm = createCrm(config), log = console, createEngine = config.conversationEngine ? conversationEngine({ crm, config, log }) : null } = {}) {
  const sessions = new Set();
  let crmLink = 'not checked';
  const checkCrm = async () => {
    const r = await crm.ping();
    crmLink = r.ok ? 'ok' : r.status === 401 ? 'secret rejected' : r.status === 503 ? 'CRM secret not set' : 'unreachable';
    return crmLink;
  };
  const keyOk = url => !config.streamKey || same(url.searchParams.get('key') ?? '', config.streamKey);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://gateway');
    if (req.method === 'GET' && url.pathname === '/health') {
      if (url.searchParams.has('check') || crmLink !== 'ok') await checkCrm();
      return send(res, 200, { ok: true, crm: crmLink, live_calls: sessions.size, conversation_engine: !!createEngine });
    }
    // Exotel's Voicebot applet asks here where to send a call's audio.
    if (req.method === 'GET' && url.pathname === '/exotel/resolve') {
      const callSid = url.searchParams.get('CallSid') ?? '';
      if (!keyOk(url) || !/^[A-Za-z0-9_-]{3,100}$/.test(callSid)) return send(res, 403, { error: 'Not allowed' });
      const host = config.publicHost || req.headers.host;
      const r = await crm.resolve(callSid);
      if (!r.ok || !host) return send(res, r.status === 404 ? 404 : 502, { error: 'Unknown call' });
      return send(res, 200, { url: `wss://${host}/stream?ticket=${encodeURIComponent(r.data.ticket)}&sample-rate=${Number(r.data.sample_rate)}` });
    }
    send(res, 404, { error: 'Not found' });
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://gateway');
    const ticket = url.searchParams.get('ticket') ?? '';
    const refuse = (status, text) => { socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\n\r\n`); socket.destroy(); };
    if (url.pathname !== '/stream' || ticket.length < 20 || ticket.length > 200) return refuse(401, 'Unauthorized');
    if (sessions.size >= config.maxSessions) return refuse(503, 'Busy');
    wss.handleUpgrade(req, socket, head, ws => {
      const session = runSession({ ws, ticket, crm, config, createEngine, log, onDone: () => sessions.delete(session) });
      sessions.add(session);
    });
  });

  return {
    server, sessions, checkCrm,
    listen: port => new Promise(resolve => server.listen(port ?? config.port, () => resolve(server.address().port))),
    async close() {
      for (const s of [...sessions]) s.finish('gateway_shutdown');
      wss.close();
      await createEngine?.settle?.(); // let ended calls hand their notes to the CRM first
      await new Promise(resolve => server.close(resolve));
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = loadConfig();
  if (!config.secret) { console.error('GATEWAY_SECRET is not set. Add it in the host\'s variables, then redeploy.'); process.exit(1); }
  if (!config.crmUrl || !config.crmUrl.startsWith('https://')) {
    console.error('CRM_GATEWAY_URL must be set to the existing HTTPS CRM gateway endpoint.');
    process.exit(1);
  }
  const gateway = createGateway({ config });
  const port = await gateway.listen();
  console.log(`Voice gateway listening on port ${port}`);
  console.log(`CRM link: ${await gateway.checkCrm()}`);
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => { void gateway.close().then(() => process.exit(0)); });
}
