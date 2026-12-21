// End-to-end test of the Pi extension against a live SPAP server.
// Requires: SPAP_BASE_URL pointing at a seppia SPAP server; skipped otherwise.
// Run: SPAP_BASE_URL=http://127.0.0.1:8690 node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import extension from './spap-extension.js';

const BASE = process.env.SPAP_BASE_URL;
const skipLive = BASE ? false : 'set SPAP_BASE_URL to run against a live SPAP server';

function fakePi() {
  const handlers = new Map();
  const tools = new Map();
  const commands = new Map();
  return {
    on(ev, fn) {
      if (!handlers.has(ev)) handlers.set(ev, []);
      handlers.get(ev).push(fn);
    },
    registerTool(t) {
      tools.set(t.name, t);
    },
    registerCommand(n, c) {
      commands.set(n, c);
    },
    async emit(ev, ...args) {
      for (const fn of handlers.get(ev) || []) await fn(...args);
    },
    tools,
    commands,
  };
}

function fakeUi() {
  return {
    notes: [],
    notify(msg, level) {
      this.notes.push([level, msg]);
    },
  };
}

test('extension mirrors a simulated agent session end to end', { skip: skipLive }, async () => {
    process.env.SPAP_BASE_URL = BASE;
    const pi = fakePi();
    const ui = fakeUi();
    const ctx = { ui };
    extension(pi);

    await pi.emit('session_start', {}, ctx);
    const note = ui.notes.map(([, m]) => m).find((m) => m.includes('SPAP session'));
    assert.ok(note, 'session_start should notify the session id');
    const sid = note.match(/sess_[0-9a-f]+/)[0];

    // a tool the agent runs before deciding to consolidate
    await pi.emit('tool_call', { toolName: 'read', input: { path: '/etc/hosts' } }, ctx);

    const tool = pi.tools.get('spap_turn');
    assert.ok(tool, 'spap_turn tool registered');
    const r1 = await tool.execute('call-1', { text: '我的名字是李雷。请只回答：记住了', max_tokens: 32 }, null, null, ctx);
    assert.ok(r1.details.turn_id, JSON.stringify(r1));

    const spans = await (await fetch(`${BASE}/v1/sessions/${sid}/spans`)).json();
    assert.equal(spans.spans.length, 1);
    assert.equal(spans.spans[0].source, '/etc/hosts');

    const r2 = await tool.execute('call-2', { text: '我叫什么名字？只回答名字。', max_tokens: 200 }, null, null, ctx);
    assert.match(r2.content[0].text, /李雷/);

    const cmd = pi.commands.get('spap-state');
    await cmd.handler('', ctx);
    assert.ok(ui.notes.some(([, m]) => m.includes(sid)), 'state command reports the session');

    await pi.emit('session_shutdown', {}, ctx);
    const gone = await fetch(`${BASE}/v1/sessions/${sid}`);
    assert.equal(gone.status, 404, 'session deleted on shutdown');
});
