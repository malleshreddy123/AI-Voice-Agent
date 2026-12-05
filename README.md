# NIVASAA AI Voice Gateway — standalone Railway service

## Important: Phase 4 transport only; live calling stays OFF

This is the complete existing Phase 4 Voice Gateway, packaged as a standalone repository.
It includes the HTTP health endpoint, Exotel resolver, bidirectional WebSocket audio transport,
secure CRM adapter, timeouts, interruption controls and isolated per-call state.

It does **not yet contain the Phase 5 Sarvam streaming speech recognition, speech synthesis,
or AI conversation engine**. No fake speech or echo engine is attached in production.
A verified stream reaching this service without an engine closes immediately and records
`no_engine`. The echo engine in tests is a stand-in only.

Deploying this repository cannot enable calling: there is no enable-calling endpoint or
variable here. Keep the CRM live-calling switch OFF. CRM connectivity alone does not mean
an AI employee can speak. Railway deployment and CRM connectivity must be verified first;
conversation-engine integration, provider verification, consent/DND checks and an explicitly
approved controlled call test are also required before live calling is enabled.

## Contents

- `src/server.js`: HTTP service, `/health`, `/exotel/resolve`, `/stream`, graceful shutdown.
- `src/crm.js`: server-to-server authenticated CRM gateway integration.
- `src/session.js`: independent sessions, audio dispatch, interruption and hang-up controls.
- `src/protocol.js`: Exotel JSON events and 16-bit PCM framing.
- `src/config.js`: environment-based configuration.
- `test/`: protocol and stand-in CRM/WebSocket tests; no real calls or provider charges.
- `package.json`, `package-lock.json`, `Dockerfile`, `railway.toml`, `.env.example`, `.gitignore`.

## Upload to your empty GitHub repository

1. Extract the ZIP. Open its `AI-Voice-Agent` folder.
2. Copy **the contents of that folder** into the root of your empty repository,
   `malleshreddy123/AI-Voice-Agent`, including `.env.example`, `.gitignore` and `.dockerignore`.
   Do not create another nested `voice-gateway` folder.
3. Commit and push using GitHub Desktop, or use these commands from that folder:

```sh
git init
git add .
git commit -m "Add standalone NIVASAA Voice Gateway"
git branch -M main
git remote add origin https://github.com/malleshreddy123/AI-Voice-Agent.git
git push -u origin main
```

These instructions are for your **new empty repository only**. Do not run them in the CRM
repository. No repository metadata is included in this ZIP, and no existing Lovable Git
connection needs to change.

## Railway deployment

1. Railway → New Project → Deploy from GitHub repo → choose `AI-Voice-Agent`.
2. Leave Root Directory at the repository root (`/`); do **not** set it to `voice-gateway`.
3. Railway reads `railway.toml` and builds the root `Dockerfile` using Node 20 and `npm ci`.
4. Add `GATEWAY_SECRET` and `CRM_GATEWAY_URL` in Railway Variables before deployment.
5. `GATEWAY_SECRET` must equal the shared secret already saved privately in the CRM as
   `VOICE_GATEWAY_SECRET`. Retrieve your saved value privately; do not paste it into chat
   or commit it. This package does not contain that value.
6. `CRM_GATEWAY_URL` is the existing HTTPS CRM `voice-gateway` function endpoint, not the
   published CRM website URL. Request the correct endpoint privately if you do not have it.
   Startup refuses to run when the secret or HTTPS endpoint is missing.
7. Settings → Networking → Generate Domain. Railway provides `PORT` and
   `RAILWAY_PUBLIC_DOMAIN`; do not hardcode a port. Optional `PUBLIC_HOST` is a hostname only.
8. Open `https://YOUR-RAILWAY-DOMAIN/health?check=1`.

Expected Phase 4 response when CRM connectivity succeeds:

```json
{"ok":true,"crm":"ok","live_calls":0,"conversation_engine":false}
```

`ok` means the HTTP process is alive; `crm` must separately be `ok` for connectivity.
The Railway `/health` check is a liveness check, not permission to place calls.
Use `?check=1` to force a fresh CRM check because a successful normal check is cached.

- `secret rejected`: Railway's shared secret does not match the CRM.
- `CRM secret not set`: the CRM side has no configured shared secret.
- `unreachable`: check the configured CRM endpoint, availability and network connectivity.
- `conversation_engine:false`: expected at Phase 4; listening and speaking are not attached.

Send only your Railway public domain and the non-secret health result for verification.
Do not enable calling or place a real call just to test deployment.

## Environment settings

See `.env.example`; all sensitive values are intentionally blank.

| Variable | Required | Default / purpose |
| --- | --- | --- |
| `GATEWAY_SECRET` | Yes | Shared CRM secret, passed only in a server-side Authorization header |
| `CRM_GATEWAY_URL` | Yes | Existing HTTPS CRM gateway function URL |
| `PORT` | Railway supplies | 8080 locally |
| `RAILWAY_PUBLIC_DOMAIN` | Railway supplies | Public hostname for generated secure stream URLs |
| `PUBLIC_HOST` | No | Override public hostname, without scheme or path |
| `STREAM_KEY` | No | Extra resolver key; also append `?key=...` to Exotel resolver configuration |
| `MAX_SESSIONS` | No | 50 simultaneous connections |
| `START_TIMEOUT_MS` | No | 10000 milliseconds to receive the stream start event |
| `IDLE_TIMEOUT_MS` | No | 15000 milliseconds without incoming audio |
| `MAX_CALL_MS` | No | 900000 milliseconds per call |

## Exotel integration — configure only for the approved test phase

The CRM remains responsible for authorized outbound initiation, agent-to-Exophone mapping,
CallerId, consent/DND eligibility, provider credentials and callback verification.
This service does not initiate Exotel calls and cannot override caller ID.

The Voicebot resolver address is:

```text
https://YOUR-RAILWAY-DOMAIN/exotel/resolve
```

Exotel supplies `CallSid`. With optional `STREAM_KEY`, configure the resolver address with
`?key=YOUR-PRIVATE-STREAM-KEY`; Exotel must also supply `CallSid`. Do not put a real key in
this README. Avoid access logs that record resolver or WebSocket query strings.

The resolver asks the CRM for a short-lived call ticket and returns:

```json
{"url":"wss://YOUR-RAILWAY-DOMAIN/stream?ticket=SHORT-LIVED-TICKET&sample-rate=8000"}
```

Only recently initiated CRM calls can resolve. The CRM validates tickets, call IDs, expiry,
replay restrictions and live-calling eligibility before returning the pinned agent/lead/project
context. The gateway never holds a database key, Exotel key or Sarvam key.

Supported incoming events: `connected`, `start`, `media`, `dtmf`, `mark`, `stop`.
Outgoing events: `media`, `mark`, `clear`. The CRM chooses 8000, 16000 or 24000 Hz;
the Exotel start message must announce matching 16-bit raw PCM. Wrong audio formats close
and report the stream. Silence, malformed messages, failures and dropped connections are
handled without sharing state between calls.

Exotel's exact account-specific applet configuration and real bidirectional audio are not
verified by packaging or the stand-in tests. Complete those checks during the approved test
phase, not by enabling all agents at deployment.

## Future conversation adapter (not part of this export)

The existing `createGateway({ createEngine })` extension passes validated CRM context and
`voice.speak(pcm, mark)`, `voice.interrupt()` and `voice.hangUp(reason)` controls to an engine.
An engine can implement `onAudio`, `onDtmf`, `onMark` and `onEnd`.
Only authorized, approved configuration should be consumed. Keep original agents and their
IDs and configurations in the CRM; do not create a second agent editor or copy agents into
Exotel. Transcript/outcome persistence is completed with the future conversation adapter;
the transport currently reports stream lifecycle statistics and errors through the CRM.

## Local install and tests

Node 20 or newer is required. The lock file pins the dependency versions.

```sh
npm ci
npm test
```

Tests run against an in-memory stand-in CRM and local WebSockets. They do not contact
Exotel or Sarvam, place calls or change CRM data.

To run locally after privately filling a copy of `.env.example` named `.env`:

```sh
node --env-file=.env src/server.js
```

`npm start` reads the hosting environment directly (Railway injects it).

## Security and operations

- Never commit `.env`, tokens, tickets, call audio, transcripts or gateway secrets.
- Only the shared gateway secret is needed here; no CRM database/service key is required.
- Keep the host and CRM endpoint administrator-controlled and use HTTPS/WSS publicly.
- Do not attach request-query logging: short-lived stream tickets are credentials.
- Do not pass secrets or customer data in engine error messages; keep diagnostics sanitized.
- The CRM is still the source of truth and enforces permissions and calling restrictions.
- Stop/redeploy the service to close active transport connections gracefully.
- This download makes no changes to the existing CRM, database, production settings or
  Lovable GitHub connection.
