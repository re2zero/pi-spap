# SPAP extension

Mirrors a Pi agent session to an SPAP server and exposes an explicit `spap_turn` tool.
The extension is inert unless `SPAP_BASE_URL` is configured.

## Enable

```bash
export SPAP_BASE_URL=http://127.0.0.1:8690
# optional:
export SPAP_API_KEY=...
export SPAP_CTX_LIMIT=524288
export SPAP_WATCH_EVENTS=1   # stream server events and surface notifications

# copy or symlink this directory into Pi's extension search path
cp -r examples/extensions/spap ~/.pi/agent/extensions/spap

# or load directly for a single run
pi -e ./examples/extensions/spap/index.js
```

On `session_start` it creates a SPAP session; `tool_call` events are queued as
span metadata (`source` prefers the tool's path/file input); `spap_turn` sends
an incremental turn with those spans; `/spap-state` reports token/message/KV
state; `session_shutdown` deletes the server session.

## Test

```bash
# unit tests (mock fetch, no server required)
node --test spap-client.test.mjs

# full extension test; the end-to-end case is skipped without SPAP_BASE_URL
SPAP_BASE_URL=http://127.0.0.1:8690 node --test

# live client integration script
node spap-integration.mjs http://127.0.0.1:8690
```

Files:

- `spap-client.mjs` — session/turn/span/SSE client.
- `spap-extension.js` — Pi extension entry point (event hooks, `spap_turn`, `/spap-state`).
- `spap-extension.test.mjs` — extension end-to-end test (skips if no server).
- `spap-integration.mjs` — live integration smoke script.
