# NIVASAA AI Voice Gateway (v2: live conversation)

An always-on service that carries live call audio between Exotel (AgentStream / Voicebot applet) and the
CRM's AI employees. It replaces v1 (audio transport only) and adds the conversation itself.

## What changed in v2

- `src/vad.js` finds where the customer starts and stops speaking.
- `src/engine.js` runs the call: greeting, one answer per thing the customer says, stopping the AI
  employee's voice when the customer talks over it, checking on a quiet line, hanging up after the
  goodbye, and asking the CRM to write the call notes.
- `/health` now reports `"conversation_engine": true`.

**What the AI employee says is decided inside the CRM, not here.** For every turn this service sends the
customer's audio to the CRM; the CRM recognises the speech, answers from the AI employee's saved setup and
approved project information, and returns the spoken reply. So this service still holds **no** database
key, Exotel key, Sarvam key or AI key, and **no new variables are required**.

## Live calling stays OFF

Deploying this cannot place or enable calls. The live-calling switch exists only inside the CRM, and the CRM
refuses to greet or answer on any call while it is off. Keep it off until a single controlled test call
is approved.

## Update your GitHub repository

1. Extract the ZIP and open its `AI-Voice-Agent` folder.
2. Copy **the contents of that folder** over the files in your `AI-Voice-Agent` repository root, replacing
   existing files (new files: `src/engine.js`, `src/vad.js`, `test/engine.test.js`).
3. Commit and push. Railway redeploys automatically.

```sh
git add .
git commit -m "Voice Gateway v2: live conversation"
git push
```

Run these only in the `AI-Voice-Agent` repository, never in the CRM repository.

## Railway

Nothing to change. Keep the two existing variables:

| Variable | Required | Purpose |
| --- | --- | --- |
| `GATEWAY_SECRET` | Yes | Same value as the CRM's privately stored `VOICE_GATEWAY_SECRET` |
| `CRM_GATEWAY_URL` | Yes | Existing HTTPS CRM `voice-gateway` function endpoint |
| `PORT`, `RAILWAY_PUBLIC_DOMAIN` | Railway supplies | |
| `PUBLIC_HOST` | No | Public hostname override, no scheme or path |
| `STREAM_KEY` | No | Extra lock; Exotel's address must then end with `?key=<value>` |
| `MAX_SESSIONS` | No | 50 simultaneous calls |
| `START_TIMEOUT_MS` | No | 10000 |
| `IDLE_TIMEOUT_MS` | No | 15000 (no audio from Exotel) |
| `MAX_CALL_MS` | No | 900000 (15 minutes) |
| `QUIET_MS` | No | 8000: how long the customer may stay quiet before the AI employee checks on them |
| `CONVERSATION_ENGINE` | No | `off` returns to transport only (calls end at once). Not a calling switch |

After the redeploy open `https://YOUR-RAILWAY-DOMAIN/health?check=1`. Expected:

```json
{"ok":true,"crm":"ok","live_calls":0,"conversation_engine":true}
```

`conversation_engine:true` means the conversation logic is loaded. It does not mean a call has been
tested: real Exotel audio is only proven by the controlled test call.

## Exotel call flow (set up once, before the test call)

1. Exotel dashboard → App Bazaar → create a new flow (app).
2. Add the **Voicebot** applet as the first step. Choose the dynamic URL option and enter
   `https://YOUR-RAILWAY-DOMAIN/exotel/resolve` (add `?key=YOUR-STREAM-KEY` only if `STREAM_KEY` is set).
   Exotel adds `CallSid` itself; the gateway answers with the one-call audio address
   `wss://YOUR-RAILWAY-DOMAIN/stream?ticket=...&sample-rate=8000`.
3. Keep the audio at 16-bit raw PCM, 8000 Hz (the CRM's saved rate). A different format is refused and recorded.
4. Add a **Hangup** applet after the Voicebot applet, so the call ends when the AI employee finishes.
5. Save the flow and note its **App ID**. It is entered in the CRM together with the AI employee's Exophone.

Calls are started only by the CRM, which sets the caller ID from the AI employee's assigned Exophone and
checks consent, do-not-call and calling hours first. This service cannot start a call.

## How a call runs

1. Exotel asks `/exotel/resolve`; an address is given only for a call the CRM started minutes ago.
2. The audio connection carries a two-minute signed ticket valid for one call and one connection.
3. The AI employee greets, then listens. About 0.7 s of quiet ends the customer's sentence.
4. Speaking over the AI employee stops its voice at once; the CRM is told which line was not fully heard.
5. 8 s of quiet: "can you hear me?"; a second time: a polite goodbye and hang-up.
6. If the CRM cannot answer (live calling switched off, credits exhausted, repeated errors) the call is
   ended rather than left silent.
7. When the call ends the CRM writes the summary, answers, score, site-visit and follow-up flags, and any
   "do not call again" request, against the call's own company only.

## Local install and tests

Node 20 or newer.

```sh
npm ci
npm test
```

28 tests run against a stand-in CRM and local connections. They contact no provider, place no calls and
change no CRM data.

## Security

- Never commit `.env`, tokens, tickets, call audio, transcripts or the gateway secret.
- Do not enable request-query logging: stream tickets are short-lived credentials.
- The CRM remains the source of truth for AI employees, permissions and calling restrictions.
