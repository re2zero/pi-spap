// Integration test against a live SPAP server.
// Usage: node spap-integration.mjs [base_url]
import assert from 'node:assert/strict';
import { SpapClient } from './spap-client.mjs';

const base = process.argv[2] || process.env.SPAP_BASE_URL || 'http://127.0.0.1:8690';
const client = new SpapClient({ baseUrl: base });

const session = await client.createSession({ ctxLimit: 32768, policy: { compact: { enabled: true } } });
console.log('session', session.session_id);

const filler = '背景资料：秋天的果园里，风从河边吹来，带着湿润泥土和成熟苹果的气味。'.repeat(300);
const r1 = await client.textTurn(session.session_id, `${filler}\n我的名字是李雷。请只回答：记住了`, { maxTokens: 64 });
console.log('turn1 prompt=%d cached=%d', r1.prompt_tokens, r1.cached_tokens);

const r2 = await client.textTurn(session.session_id, '我叫什么名字？只回答名字。', {
  maxTokens: 64,
  spanMeta: [{ span_id: 'sp_it_1', kind: 'tool_output', source: '/tmp/x', pin: false }],
});
console.log('turn2 prompt=%d cached=%d content=%j', r2.prompt_tokens, r2.cached_tokens, r2.output?.content);
assert.ok(r2.cached_tokens / r2.prompt_tokens >= 0.9, 'cached prefix ratio');
assert.ok((r2.output?.content || '').includes('李雷'), 'session remembers the name');

const st = await client.state(session.session_id);
assert.ok(st.tokens > 0 && st.messages === 4, `state ${JSON.stringify(st)}`);

const spans = await client.spans(session.session_id);
assert.equal(spans.spans.length, 1);

// idempotent replay of the same turn must return the same turn id
const replay = await client.turn(session.session_id, {
  seq: 3,
  idempotencyKey: 'it-fixed',
  parts: [{ type: 'text', text: 'ignored' }],
  maxTokens: 8,
});
const replay2 = await client.turn(session.session_id, {
  seq: 3,
  idempotencyKey: 'it-fixed',
  parts: [{ type: 'text', text: 'ignored' }],
  maxTokens: 8,
});
assert.equal(replay.turn_id, replay2.turn_id, 'idempotent replay');

await client.deleteSession(session.session_id);
console.log('integration OK');
