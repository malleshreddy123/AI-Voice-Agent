// The only way this service reads or writes CRM data. The secret goes in a header and is never logged.
export function createCrm({ crmUrl, secret, fetchImpl = fetch, timeoutMs = 5000 }) {
  async function call(body) {
    let res;
    try {
      res = await fetchImpl(crmUrl, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
        body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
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
    /** Reporting must never break a live call, so failures are logged and swallowed. */
    event: async (ticket, type, payload = {}) => {
      const r = await call({ action: 'event', ticket, type, payload });
      if (!r.ok) console.error(`[crm] could not record ${type} (status ${r.status})`);
    },
  };
}
