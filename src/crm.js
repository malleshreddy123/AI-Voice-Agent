// The only way this service reads or writes CRM data. The secret goes in a header and is never logged.
export function createCrm({ crmUrl, secret, fetchImpl = fetch, timeoutMs = 5000 }) {
  async function call(body, wait = timeoutMs) {
    let res;
    try {
      res = await fetchImpl(crmUrl, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
        body: JSON.stringify(body), signal: AbortSignal.timeout(wait),
      });
    } catch (e) {
      return { ok: false, status: 0, data: { error: e instanceof Error ? e.name : 'unreachable' } };
    }
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  }
  return {
    ping: () => call({ action: 'ping' }),
    resolve: callSid => call({ action: 'resolve', call_sid: callSid }),
    start: (ticket, callSid, streamSid) => call({ action: 'start', ticket, call_sid: callSid, stream_sid: streamSid }),
    /** One step of the conversation (greet, turn, silence, finish). Listening, thinking and speaking take a few seconds, so it may wait longer. */
    talk: (ticket, action, extra = {}, wait = 25_000) => call({ action, ticket, ...extra }, wait),
    /** Reporting must never break a live call, so failures are logged and swallowed. */
    event: async (ticket, type, payload = {}) => {
      const r = await call({ action: 'event', ticket, type, payload });
      if (!r.ok) console.error(`[crm] could not record ${type} (status ${r.status})`);
    },
  };
}
