// Pi extension: mirrors the agent session onto a SPAP server and exposes
// an explicit spap_turn tool. Activate with SPAP_BASE_URL (optional
// SPAP_API_KEY, SPAP_CTX_LIMIT, SPAP_WATCH_EVENTS=1).

import { SpapClient } from './spap-client.mjs';

function toolName(event) {
  return event?.toolName || event?.tool?.name || event?.name || 'tool';
}

function toolInput(event) {
  return event?.input || event?.tool?.input || event?.args || {};
}

export default function (pi) {
  const baseUrl = process.env.SPAP_BASE_URL;
  if (!baseUrl) return; // extension is inert unless a SPAP server is configured

  const client = new SpapClient({ baseUrl, apiKey: process.env.SPAP_API_KEY || '' });
  let session = null;
  let pendingSpans = [];
  let watcher = null;

  async function watch(ctx) {
    while (session) {
      try {
        for await (const ev of client.events(session.session_id)) {
          if (ev.event === 'compaction_ready') {
            ctx.ui?.notify?.('SPAP: compaction candidate ready', 'info');
          } else if (ev.event === 'error') {
            ctx.ui?.notify?.(`SPAP error: ${ev.data?.code ?? 'unknown'}`, 'error');
          }
        }
      } catch {
        if (!session) return;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  pi.on('session_start', async (_event, ctx) => {
    try {
      session = await client.createSession({
        ctxLimit: Number(process.env.SPAP_CTX_LIMIT || 524288),
        policy: { compact: { enabled: true } },
      });
      ctx.ui?.notify?.(`SPAP session ${session.session_id} on ${baseUrl}`, 'info');
      if (process.env.SPAP_WATCH_EVENTS === '1') watcher = watch(ctx);
    } catch (e) {
      ctx.ui?.notify?.(`SPAP: cannot create session: ${e.message}`, 'error');
      session = null;
    }
  });

  // Keep provenance facts for the next turn; the server decides what to drop.
  pi.on('tool_call', async (event) => {
    if (!session) return;
    const input = toolInput(event);
    pendingSpans.push({
      span_id: `sp_${Date.now()}_${pendingSpans.length}`,
      kind: 'tool_call',
      tool: toolName(event),
      source: input.path || input.file_path || input.filePath || String(input.command || '').slice(0, 160),
      pin: false,
      priority: 'normal',
    });
  });

  pi.on('session_shutdown', async () => {
    const s = session;
    session = null;
    if (watcher) {
      try {
        watcher.catch?.(() => {});
      } catch {}
      watcher = null;
    }
    if (s) {
      try {
        await client.deleteSession(s.session_id);
      } catch {}
    }
  });

  pi.registerCommand('spap-state', {
    description: 'Show the SPAP session state',
    handler: async (_args, ctx) => {
      if (!session) return ctx.ui?.notify?.('SPAP: no session', 'info');
      try {
        const st = await client.state(session.session_id);
        ctx.ui?.notify?.(
          `SPAP ${st.session_id}: ${st.tokens} tokens, ${st.messages} messages, kv=${st.kv_tier}`,
          'info',
        );
      } catch (e) {
        ctx.ui?.notify?.(`SPAP state failed: ${e.message}`, 'error');
      }
    },
  });

  pi.registerTool({
    name: 'spap_turn',
    label: 'SPAP turn',
    description: 'Send an incremental turn to the SPAP session and return the reply.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'The delta to append to the session' },
        max_tokens: { type: 'number', description: 'Maximum reply tokens' },
      },
      required: ['text'],
    },
    async execute(_toolCallId, params) {
      if (!session) {
        return { content: [{ type: 'text', text: 'SPAP: no session' }], details: {} };
      }
      const spans = pendingSpans;
      pendingSpans = [];
      try {
        const r = await client.turn(session.session_id, {
          parts: [{ type: 'text', text: params.text }],
          spanMeta: spans,
          maxTokens: params.max_tokens ?? 512,
        });
        return {
          content: [{ type: 'text', text: r.output?.content || '' }],
          details: {
            turn_id: r.turn_id,
            prompt_tokens: r.prompt_tokens,
            cached_tokens: r.cached_tokens,
          },
        };
      } catch (e) {
        return { content: [{ type: 'text', text: `SPAP turn failed: ${e.message}` }], details: {} };
      }
    },
  });
}
