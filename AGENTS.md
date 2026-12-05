# voice-gateway rules
- Separate Node service (deployed by the owner, not part of the CRM build); it never holds the database key or provider keys and reaches CRM data only through the voice-gateway function with GATEWAY_SECRET, because Lovable Cloud keys cannot leave the backend.
- Per-call state lives in runSession's closure; no module-level call state, so concurrent calls cannot mix.
- The conversation plugs in through createEngine(context, voice); with none attached a verified call is ended, never left silent or answered with fake audio.
- Never log tickets, secrets or phone numbers; log the CRM session id only.
