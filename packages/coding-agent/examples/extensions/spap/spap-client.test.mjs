// Unit tests for the SPAP client with an injected fetch. Run: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import { SpapClient, SpapError } from './spap-client.mjs';

function responder(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const call = { url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : undefined, headers: init.headers };
    calls.push(call);
    return handler(call);
  };
  return { calls, fetchImpl };
}

function jsonResponse(status, obj) {
  return { ok: status >= 200 && status < 300, status, statusText: String(status), json: async () => obj };
}

test('createSession posts the configured fields', async () => {
  const { calls, fetchImpl } = responder(() => jsonResponse(200, { session_id: 'sess_1' }));
  const c = new SpapClient({ baseUrl: 'http://x:8690/', fetchImpl });
  const out = await c.createSession({ ctxLimit: 32768, kv: 'seal2', policy: { compact: { enabled: true } } });
  assert.equal(out.session_id, 'sess_1');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].url, 'http://x:8690/v1/sessions');
  assert.deepEqual(calls[0].body, { ctx_limit: 32768, kv: 'seal2', policy: { compact: { enabled: true } } });
});

test('turn auto-increments seq and uses distinct idempotency keys', async () => {
  const { calls, fetchImpl } = responder((call) => jsonResponse(200, { turn_id: `t${call.body.seq}` }));
  const c = new SpapClient({ baseUrl: 'http://x', fetchImpl });
  await c.textTurn('sess_1', 'a');
  await c.textTurn('sess_1', 'b');
  assert.equal(calls[0].body.seq, 1);
  assert.equal(calls[1].body.seq, 2);
  assert.notEqual(calls[0].body.idempotency_key, calls[1].body.idempotency_key);
  assert.deepEqual(calls[0].body.parts, [{ type: 'text', text: 'a' }]);
});

test('turn honours explicit seq and idempotency key (replay)', async () => {
  const { calls, fetchImpl } = responder(() => jsonResponse(200, { turn_id: 't' }));
  const c = new SpapClient({ baseUrl: 'http://x', fetchImpl });
  await c.textTurn('s', 'a', { seq: 7, idempotencyKey: 'fixed' });
  await c.textTurn('s', 'a', { seq: 7, idempotencyKey: 'fixed' });
  assert.equal(calls[0].body.seq, 7);
  assert.equal(calls[1].body.seq, 7);
  assert.equal(calls[0].body.idempotency_key, calls[1].body.idempotency_key);
});

test('span metadata is forwarded', async () => {
  const { calls, fetchImpl } = responder(() => jsonResponse(200, {}));
  const c = new SpapClient({ baseUrl: 'http://x', fetchImpl });
  await c.textTurn('s', 'a', { spanMeta: [{ span_id: 'sp_1', kind: 'tool_output', pin: false }] });
  assert.deepEqual(calls[0].body.span_meta, [{ span_id: 'sp_1', kind: 'tool_output', pin: false }]);
});

test('errors map to SpapError with status and code', async () => {
  const { fetchImpl } = responder(() => jsonResponse(409, { error: { code: 'seq_conflict', message: 'bad seq' } }));
  const c = new SpapClient({ baseUrl: 'http://x', fetchImpl });
  await assert.rejects(() => c.textTurn('s', 'a'), (e) => {
    assert.ok(e instanceof SpapError);
    assert.equal(e.status, 409);
    assert.equal(e.code, 'seq_conflict');
    return true;
  });
});

test('events parses SSE frames', async () => {
  const enc = new TextEncoder();
  const body = new ReadableStream({
    start(ctrl) {
      ctrl.enqueue(enc.encode('event: turn_done\ndata: {"seq":1}\n\n'));
      ctrl.enqueue(enc.encode(': keep-alive\n\n'));
      ctrl.enqueue(enc.encode('event: compaction_ready\ndata: {"saved_tokens":10}\n\n'));
      ctrl.close();
    },
  });
  const fetchImpl = async () => ({ ok: true, status: 200, body });
  const c = new SpapClient({ baseUrl: 'http://x', fetchImpl });
  const got = [];
  for await (const ev of c.events('s')) got.push(ev);
  assert.deepEqual(got, [
    { event: 'turn_done', data: { seq: 1 } },
    { event: 'compaction_ready', data: { saved_tokens: 10 } },
  ]);
});

test('deleteSession issues DELETE on the session path', async () => {
  const { calls, fetchImpl } = responder(() => jsonResponse(200, { closed: true }));
  const c = new SpapClient({ baseUrl: 'http://x', fetchImpl });
  await c.deleteSession('sess_1');
  assert.equal(calls[0].method, 'DELETE');
  assert.equal(calls[0].url, 'http://x/v1/sessions/sess_1');
});
