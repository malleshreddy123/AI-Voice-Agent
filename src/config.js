// Every setting comes from the host's environment. Nothing secret is written in this repository.
const number = (value, fallback) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback);

export function loadConfig(env = process.env) {
  return {
    port: number(env.PORT, 8080),
    // The CRM's gateway door. The address is public; the secret below is what opens it.
    crmUrl: env.CRM_GATEWAY_URL || '',
    secret: env.GATEWAY_SECRET || '',
    // Optional extra lock: when set, Exotel's configured address must carry ?key=<this value>.
    streamKey: env.STREAM_KEY || '',
    publicHost: env.PUBLIC_HOST || env.RAILWAY_PUBLIC_DOMAIN || '',
    maxSessions: number(env.MAX_SESSIONS, 50),
    startTimeoutMs: number(env.START_TIMEOUT_MS, 10_000),
    idleTimeoutMs: number(env.IDLE_TIMEOUT_MS, 15_000),
    maxCallMs: number(env.MAX_CALL_MS, 15 * 60_000),
    // The AI employee's conversation. CONVERSATION_ENGINE=off makes every call end at once (transport only).
    conversationEngine: env.CONVERSATION_ENGINE !== 'off',
    // How long the customer may stay quiet before the AI employee checks they are still there.
    quietMs: number(env.QUIET_MS, 8000),
  };
}
