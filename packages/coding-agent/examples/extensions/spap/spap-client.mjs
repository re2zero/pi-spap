// SPAP v0.1 client used by the Pi extension and its tests.
// See work/spap/spec/SPAP-v0.1.md.

export class SpapError extends Error {
  constructor(status, code, message) {
    super(message || `SPAP error ${status}`);
    this.name = 'SpapError';
    this.status = status;
    this.code = code || 'unknown';
  }
}

export class SpapClient {
  constructor({ baseUrl, apiKey = '', fetchImpl = globalThis.fetch } = {}) {
    if (!baseUrl) throw new Error('baseUrl is required');
    if (typeof fetchImpl !== 'function') throw new Error('fetch is required');
    this.base = String(baseUrl).replace(/\/+$/, '');
    this.apiKey = apiKey;
    this.fetchImpl = fetchImpl;
    this.seq = new Map(); // session id -> last accepted seq
  }

  headers(extra = {}) {
    const h = { 'Content-Type': 'application/json', ...extra };
    if (this.apiKey) h.Authorization = `Bearer ${this.apiKey}`;
    return h;
  }

  async request(method, path, body) {
    const res = await this.fetchImpl(this.base + path, {
      method,
      headers: this.headers(),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok) {
      const err = data && data.error ? data.error : {};
      throw new SpapError(res.status, err.code, err.message || res.statusText);
    }
    return data;
  }

  createSession({ model, ctxLimit, kv, ttlSeconds, policy } = {}) {
    const body = {};
    if (model !== undefined) body.model = model;
    if (ctxLimit !== undefined) body.ctx_limit = ctxLimit;
    if (kv !== undefined) body.kv = kv;
    if (ttlSeconds !== undefined) body.ttl_seconds = ttlSeconds;
    if (policy !== undefined) body.policy = policy;
    return this.request('POST', '/v1/sessions', body);
  }

  state(sessionId) {
    return this.request('GET', `/v1/sessions/${encodeURIComponent(sessionId)}`);
  }

  spans(sessionId) {
    return this.request('GET', `/v1/sessions/${encodeURIComponent(sessionId)}/spans`);
  }

  deleteSession(sessionId) {
    return this.request('DELETE', `/v1/sessions/${encodeURIComponent(sessionId)}`);
  }

  // One incremental turn. seq is auto-incremented per session unless given;
  // an idempotency key is generated per call unless given.
  async turn(sessionId, { parts, spanMeta, maxTokens = 512, sampling, seq, idempotencyKey } = {}) {
    if (!Array.isArray(parts) || parts.length === 0) throw new Error('parts must be a non-empty array');
    const nextSeq = seq ?? (this.seq.get(sessionId) ?? 0) + 1;
    const key = idempotencyKey ?? (globalThis.crypto?.randomUUID?.() ?? `k-${Date.now()}-${nextSeq}`);
    const body = { seq: nextSeq, idempotency_key: key, parts };
    if (spanMeta !== undefined) body.span_meta = spanMeta;
    if (maxTokens !== undefined) body.max_tokens = maxTokens;
    if (sampling !== undefined) body.sampling = sampling;
    const out = await this.request('POST', `/v1/sessions/${encodeURIComponent(sessionId)}/turns`, body);
    this.seq.set(sessionId, Math.max(this.seq.get(sessionId) ?? 0, nextSeq));
    return out;
  }

  textTurn(sessionId, text, opts = {}) {
    return this.turn(sessionId, { ...opts, parts: [{ type: 'text', text }] });
  }

  // Server-Sent Events from /events, parsed into {event, data} objects.
  async *events(sessionId, { signal } = {}) {
    const res = await this.fetchImpl(this.base + `/v1/sessions/${encodeURIComponent(sessionId)}/events`, {
      headers: this.headers({ Accept: 'text/event-stream' }),
      signal,
    });
    if (!res.ok) {
      let data = null;
      try {
        data = await res.json();
      } catch {}
      const err = data && data.error ? data.error : {};
      throw new SpapError(res.status, err.code, err.message || res.statusText);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const frame = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        let event = 'message';
        const data = [];
        for (const line of frame.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) data.push(line.slice(5).trim());
          else if (line.startsWith('retry:')) continue;
        }
        if (data.length) yield { event, data: JSON.parse(data.join('\n')) };
      }
    }
  }
}
