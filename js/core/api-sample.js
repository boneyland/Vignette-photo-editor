// The `sample` capability built on the Claude API with a key the person pastes in, for when the page is not running
// inside Claude (where `window.claude.use('sample')` provides it). Same shape as the host's and as `mockSample()` in
// ui/claude.js: sample(prompt, opts) runs a turn, with tools if opts.tools; sample.json(prompt, opts) returns parsed
// JSON; sample.limits() says what it accepts. Errors are thrown as { code } with the host's codes, so every caller's
// handling still applies. The key lives only in this closure: it is never stored, and it is sent only to the API.
const API = 'https://api.anthropic.com/v1/messages';
const VERSION = '2026-10-21';
// 'quick' calls (names, short judgements) go to the small model; everything else to the default one
const MODELS = { default: 'claude-opus-5-5', quick: 'claude-haiku-5-5' };
const EFFORT = { default: 'medium', quick: 'low' };
const MAX_TOKENS = { default: 32000, quick: 8000 };
const MAX_ROUNDS = 16; // tool-use round trips in one turn
const JSON_SYSTEM = 'Reply with only the JSON value the request asks for: no prose before or after it, no code fences.';

/** @param {string} key an Anthropic API key */
export function apiSample(key, o = {}) {
  /** @type {(code: string) => void} called once when the API refuses the key */
  const onRejected = o.onRejected || (() => {});
  const err = (code, message, text) => Object.assign({ code, message: message || code }, text ? { text } : {});

  async function post(body, signal) {
    let r;
    try {
      r = await fetch(API, {
        method: 'POST',
        signal,
        headers: {
          'content-type': 'application/json',
          'x-api-key': key,
          'anthropic-version': VERSION,
          'anthropic-beta': 'server-side-fallback-2026-07-01',
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        body: JSON.stringify(body),
      });
    } catch (e) {
      if (signal && signal.aborted) throw err('cancelled');
      throw err('upstream_error', 'Could not reach the Claude API');
    }
    if (r.ok) return r;
    /** @type {any} */
    let j = null;
    try {
      j = await r.json();
    } catch (e) {}
    const type = j && j.error && j.error.type,
      msg = (j && j.error && j.error.message) || 'HTTP ' + r.status;
    if (r.status === 401 || type === 'authentication_error') {
      onRejected('key_rejected');
      throw err('key_rejected', msg);
    }
    if (r.status === 403 || type === 'permission_error') throw err('key_forbidden', msg);
    if (r.status === 429 || type === 'rate_limit_error') throw err('rate_limited', msg);
    if (r.status === 413 || /prompt is too long|too many tokens|request_too_large/i.test(msg + ' ' + type)) throw err('prompt_too_large', msg);
    if (/credit balance/i.test(msg)) throw err('no_credit', msg);
    if (r.status === 400 && /image/i.test(msg)) throw err('image_rejected', msg);
    throw err('upstream_error', msg);
  }

  // one streamed request: the finished message's content blocks and stop reason; onText gets the text written so far
  async function stream(body, signal, onText, acc) {
    const r = await post(Object.assign({ stream: true }, body), signal);
    if (!r.body) throw err('upstream_error', 'no response body');
    const reader = r.body.getReader(),
      dec = new TextDecoder();
    /** @type {any[]} */
    const blocks = [];
    /** @type {string[]} */
    const partial = [];
    let buf = '',
      stop = null,
      /** @type {any} */
      details = null;
    const handle = ev => {
      if (ev.type === 'content_block_start') {
        blocks[ev.index] = Object.assign({}, ev.content_block);
        if (blocks[ev.index].type === 'tool_use') partial[ev.index] = '';
      } else if (ev.type === 'content_block_delta') {
        const b = blocks[ev.index],
          d = ev.delta || {};
        if (!b) return;
        if (d.type === 'text_delta') {
          b.text = (b.text || '') + d.text;
          acc.text += d.text;
          if (onText) {
            try {
              onText({ text: acc.text, delta: d.text });
            } catch (e) {}
          }
        } else if (d.type === 'input_json_delta') partial[ev.index] += d.partial_json || '';
        else if (d.type === 'thinking_delta') b.thinking = (b.thinking || '') + d.thinking;
        else if (d.type === 'signature_delta') b.signature = (b.signature || '') + d.signature;
      } else if (ev.type === 'content_block_stop') {
        const b = blocks[ev.index];
        if (b && b.type === 'tool_use') {
          // eager input streaming hands over the arguments unchecked: a parse that fails is reported back to Claude
          try {
            b.input = partial[ev.index] ? JSON.parse(partial[ev.index]) : {};
          } catch (e) {
            b.input = {};
            b.badInput = true;
          }
        }
      } else if (ev.type === 'message_delta') {
        if (ev.delta && ev.delta.stop_reason) stop = ev.delta.stop_reason;
        if (ev.delta && ev.delta.stop_details) details = ev.delta.stop_details;
      } else if (ev.type === 'error') {
        const t = ev.error && ev.error.type;
        throw err(t === 'rate_limit_error' ? 'rate_limited' : 'upstream_error', (ev.error && ev.error.message) || t, acc.text);
      }
    };
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const data = chunk
            .split('\n')
            .filter(l => l.startsWith('data:'))
            .map(l => l.slice(5).trimStart())
            .join('\n');
          if (data) handle(JSON.parse(data));
        }
      }
    } catch (e) {
      if (signal && signal.aborted) throw err('cancelled', undefined, acc.text);
      if (e && /** @type {any} */ (e).code) throw e;
      throw err('upstream_error', 'The stream from the Claude API broke off', acc.text);
    }
    if (signal && signal.aborted) throw err('cancelled', undefined, acc.text);
    return { blocks: blocks.filter(Boolean), stop, details };
  }

  // after a server-side fallback, the turn goes back without the declining model's thinking and tool calls
  const echo = blocks => {
    let last = -1;
    blocks.forEach((b, i) => {
      if (b.type === 'fallback') last = i;
    });
    return blocks.filter((b, i) => i >= last || !['thinking', 'redacted_thinking', 'connector_text', 'tool_use'].includes(b.type));
  };
  const clean = b => {
    if (b.type !== 'tool_use' || !b.badInput) return b;
    const c = Object.assign({}, b);
    delete c.badInput;
    return c;
  };

  // the browser encodes it: no string building, so no argument-count or stack limits on large images
  const b64 = blob =>
    new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result).slice(String(r.result).indexOf(',') + 1));
      r.onerror = () => rej(err('image_rejected', 'could not read the image'));
      r.readAsDataURL(blob);
    });

  async function userContent(prompt, images) {
    const list = images ? (Array.isArray(images) ? images : [images]) : [];
    const out = [];
    for (const im of list) out.push({ type: 'image', source: { type: 'base64', media_type: im.type || 'image/jpeg', data: await b64(im) } });
    out.push({ type: 'text', text: typeof prompt === 'string' ? prompt : JSON.stringify(prompt) });
    return out;
  }

  const result = v => (typeof v === 'string' ? v : v === undefined ? 'Done.' : JSON.stringify(v));

  async function run(json, prompt, opts) {
    opts = opts || {};
    const signal = opts.signal,
      tier = opts.modelTier === 'quick' ? 'quick' : 'default';
    if (signal && signal.aborted) throw err('cancelled');
    /** @type {any} */
    const base = {
      model: MODELS[tier],
      max_tokens: MAX_TOKENS[tier],
      output_config: { effort: EFFORT[tier] },
      fallbacks: 'default',
    };
    if (json) base.system = JSON_SYSTEM;
    const tools = !json && Array.isArray(opts.tools) ? opts.tools : [];
    if (tools.length)
      base.tools = tools.map(t => ({
        name: t.name,
        description: t.description || t.name,
        input_schema: t.inputSchema || { type: 'object', properties: {} },
        eager_input_streaming: true,
      }));
    const messages = [{ role: 'user', content: await userContent(prompt, opts.images) }];
    const acc = { text: '' };
    let last = '',
      truncated = false;
    for (let round = 0; ; round++) {
      const turnStart = acc.text.length;
      const res = await stream(Object.assign({}, base, { messages }), signal, opts.onText, acc);
      if (res.stop === 'refusal') throw err('refused', (res.details && res.details.explanation) || 'refused', acc.text);
      const text = res.blocks
        .filter(b => b.type === 'text')
        .map(b => b.text || '')
        .join('');
      if (text.trim()) last = text;
      truncated = res.stop === 'max_tokens';
      const kept = echo(res.blocks),
        calls = kept.filter(b => b.type === 'tool_use');
      if (res.stop !== 'tool_use' || !calls.length || round >= MAX_ROUNDS) break;
      if (acc.text.length > turnStart && !/\s$/.test(acc.text)) acc.text += '\n';
      messages.push({ role: 'assistant', content: kept.map(clean) });
      const answers = [];
      for (const c of calls) {
        if (signal && signal.aborted) throw err('cancelled', undefined, acc.text);
        const t = tools.find(x => x.name === c.name);
        if (!t) {
          answers.push({ type: 'tool_result', tool_use_id: c.id, content: 'No tool named ' + c.name, is_error: true });
          continue;
        }
        if (c.badInput) {
          answers.push({ type: 'tool_result', tool_use_id: c.id, content: 'INVALID_JSON: the arguments did not parse. Send them again.', is_error: true });
          continue;
        }
        try {
          const v = await t.execute(c.input || {}, { signal: signal || new AbortController().signal });
          answers.push({ type: 'tool_result', tool_use_id: c.id, content: result(v) });
        } catch (e) {
          if (signal && signal.aborted) throw err('cancelled', undefined, acc.text);
          answers.push({ type: 'tool_result', tool_use_id: c.id, content: 'Error: ' + ((e && /** @type {any} */ (e).message) || String(e)), is_error: true });
        }
      }
      messages.push({ role: 'user', content: answers });
    }
    if (json) {
      const v = parseJSON(last);
      if (v === undefined) throw err('invalid_json', 'not JSON', last.slice(0, 400));
      return v;
    }
    if (!last.trim() && !acc.text.trim()) throw err('empty_completion');
    return { text: last || acc.text, truncated, modelTierApplied: tier };
  }

  const f = (prompt, opts) => run(false, prompt, opts);
  f.json = (prompt, opts) => run(true, prompt, opts);
  f.limits = async () => ({
    maxPromptBytes: 1000000,
    images: { maxCount: 8, maxInputBytes: 5000000, mediaTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] },
    tools: { maxCount: 64 },
  });
  f.viaKey = true;
  return f;
}

// the JSON value in a reply: the whole text, or the text inside a code fence, or from the first { or [ to its match
export function parseJSON(text) {
  const s = String(text || '').trim();
  const tries = [s];
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(s);
  if (fence) tries.push(fence[1].trim());
  const i = s.search(/[[{]/);
  if (i >= 0) {
    const close = s[i] === '{' ? '}' : ']';
    tries.push(s.slice(i, s.lastIndexOf(close) + 1));
  }
  for (const t of tries) {
    if (!t) continue;
    try {
      return JSON.parse(t);
    } catch (e) {}
  }
  return undefined;
}

// a quick check that the key works, without spending tokens: list the models it can use
export async function checkKey(key, signal) {
  let r;
  try {
    r = await fetch('https://api.anthropic.com/v1/models?limit=1', {
      signal,
      headers: { 'x-api-key': key, 'anthropic-version': VERSION, 'anthropic-dangerous-direct-browser-access': 'true' },
    });
  } catch (e) {
    return { ok: false, code: 'offline' };
  }
  if (r.ok) return { ok: true };
  return { ok: false, code: r.status === 401 ? 'key_rejected' : r.status === 403 ? 'key_forbidden' : 'upstream_error', status: r.status };
}
