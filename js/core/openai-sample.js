// The `sample` capability over an OpenAI-compatible Chat Completions API (OpenAI, OpenRouter, Ollama, LM Studio and
// others), for More > AI provider and key. Same shape as apiSample() in api-sample.js: sample(prompt, opts) runs a turn
// with tools, sample.json(prompt, opts) returns parsed JSON, sample.limits() says what it accepts, and errors carry the
// host's codes. The key, if the provider needs one, lives only in this closure.
import { parseJSON } from './api-sample.js';

const MAX_ROUNDS = 16;
const JSON_SYSTEM = 'Reply with only the JSON value the request asks for: no prose before or after it, no code fences.';
// the path goes before any query (an address such as …/v1?api-version=… keeps its query)
/** @type {(base: string, p: string) => string} */
const join = (base, p) => {
  const b = String(base),
    q = b.indexOf('?');
  return q < 0 ? b.replace(/\/+$/, '') + p : b.slice(0, q).replace(/\/+$/, '') + p + b.slice(q);
};
// an error body's message: { error: { message } }, { error: '…' }, { message }, or Gemini's [{ error: { … } }]
/** @type {(j: any) => string} */
const errorMessage = j => {
  const o = Array.isArray(j) ? j[0] : j,
    e = o && (o.error || o);
  const m = e && (typeof e === 'string' ? e : e.message);
  return m == null ? '' : typeof m === 'string' ? m : JSON.stringify(m);
};
// a refused key is not always a 401: Gemini answers 400 'API key not valid' or 'Please pass a valid API key'
/** @type {(status: number, msg: string) => boolean} */
const keyRefused = (status, msg) => status === 401 || (status === 400 && /api.?key.*(not valid|invalid|expired)|(valid|invalid|expired).*api.?key/i.test(msg));
// ids in a model list that cannot hold a conversation (embeddings, speech, image and video generation, moderation)
const NOT_CHAT =
  /embed|whisper|\btts\b|-tts|dall-e|imagen|\bveo|moderation|transcribe|realtime|audio|davinci|babbage|\baqa\b|sora|gpt-image|-image(-|$)|image-generation|rerank/i;

// an address as typed, made usable: a missing scheme becomes http:// for this computer and private networks (Ollama,
// LM Studio) and https:// otherwise; anything but http(s) is refused (null)
export function normalizeBase(s) {
  let a = String(s || '')
    .trim()
    .replace(/\/+$/, '');
  if (!a) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(a)) {
    const v6 = /^\[([^\]]*)\]/.exec(a),
      host = v6 ? v6[1] : a.replace(/[:/].*$/, '');
    const local = /^(localhost|127\.\d+\.\d+\.\d+|::1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|[^.]+\.local)$/i.test(host);
    a = (local ? 'http://' : 'https://') + a;
  }
  try {
    const u = new URL(a);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return a;
  } catch (e) {
    return null;
  }
}

/** @param {{ base: string, key?: string, model: string, quickModel?: string, onRejected?: (code: string) => void }} cfg */
export function openaiSample(cfg) {
  const onRejected = cfg.onRejected || (() => {});
  const err = (code, message, text) => Object.assign({ code, message: message || code }, text ? { text } : {});
  const headers = () => {
    /** @type {Record<string, string>} */
    const h = { 'content-type': 'application/json' };
    if (cfg.key) h.authorization = 'Bearer ' + cfg.key;
    return h;
  };

  async function post(body, signal) {
    let r;
    try {
      r = await fetch(join(cfg.base, '/chat/completions'), { method: 'POST', signal, headers: headers(), body: JSON.stringify(body) });
    } catch (e) {
      if (signal && signal.aborted) throw err('cancelled');
      throw err('upstream_error', 'Could not reach ' + cfg.base);
    }
    if (r.ok) return r;
    let msg = 'HTTP ' + r.status;
    try {
      msg = errorMessage(await r.json()) || msg;
    } catch (e) {}
    throw classify(r.status, msg);
  }
  function classify(status, msg) {
    if (keyRefused(status, msg)) {
      onRejected('key_rejected');
      return err('key_rejected', msg);
    }
    if (status === 402 || /insufficient.?(credit|quota|balance)|out of credit/i.test(msg)) return err('no_credit', msg);
    if (status === 429) return err('rate_limited', msg);
    if (status === 403) return err('key_forbidden', msg);
    if (/\btools?\b|function.?call/i.test(msg) && (status === 400 || status === 404)) return err('tools_unavailable', msg);
    if (/image|vision|multimodal/i.test(msg) && (status === 400 || status === 404)) return err('images_unavailable', msg);
    if (status === 404 || /model.*(not found|does not exist)|no such model|not a valid model/i.test(msg)) return err('model_missing', msg);
    if (status === 413 || /context length|too long|maximum context|too many tokens/i.test(msg)) return err('prompt_too_large', msg);
    return err('upstream_error', msg);
  }

  // one streamed request: { text, calls, finish }; onText gets all the text written so far in this turn
  async function stream(body, signal, onText, acc) {
    const r = await post(Object.assign({ stream: true }, body), signal);
    if (!r.body) throw err('upstream_error', 'no response body');
    const reader = r.body.getReader(),
      dec = new TextDecoder();
    /** @type {{ id: string, name: string, args: string, extra?: any }[]} */
    const calls = [];
    let buf = '',
      text = '',
      finish = null,
      done = false;
    const handle = j => {
      if (Array.isArray(j)) j = j[0] || {};
      if (j.error) throw classify(Number(j.error.code) || 0, errorMessage(j) || 'stream error');
      const c = j.choices && j.choices[0];
      if (!c) return;
      const d = c.delta || c.message || {};
      if (typeof d.content === 'string' && d.content) {
        text += d.content;
        acc.text += d.content;
        if (onText) {
          try {
            onText({ text: acc.text, delta: d.content });
          } catch (e) {}
        }
      }
      for (const t of d.tool_calls || []) {
        const i = typeof t.index === 'number' ? t.index : calls.length;
        const slot = calls[i] || (calls[i] = { id: '', name: '', args: '' });
        if (t.id) slot.id = t.id;
        // Gemini's thought signature: it must go back with the call, or the next round is refused
        if (t.extra_content) slot.extra = Object.assign(slot.extra || {}, t.extra_content);
        if (t.function && t.function.name) slot.name += t.function.name;
        if (t.function && t.function.arguments)
          slot.args += typeof t.function.arguments === 'string' ? t.function.arguments : JSON.stringify(t.function.arguments);
      }
      if (c.finish_reason) finish = c.finish_reason;
    };
    try {
      while (!done) {
        const { value, done: end } = await reader.read();
        if (end) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i).replace(/^\r?\n\r?\n/, '');
          const data = chunk
            .split(/\r?\n/)
            .filter(l => l.startsWith('data:'))
            .map(l => l.slice(5).trim())
            .join('\n');
          if (!data) continue;
          if (data === '[DONE]') {
            done = true;
            break;
          }
          /** @type {any} */
          let j;
          try {
            j = JSON.parse(data);
          } catch (e) {
            // failing is safer than skipping: a dropped event could lose text or a tool call's arguments
            throw err('upstream_error', 'The provider sent a stream event that is not JSON: ' + data.slice(0, 120), acc.text);
          }
          handle(j);
        }
      }
    } catch (e) {
      if (signal && signal.aborted) throw err('cancelled', undefined, acc.text);
      if (e && /** @type {any} */ (e).code) throw e;
      throw err('upstream_error', 'The stream broke off', acc.text);
    }
    if (signal && signal.aborted) throw err('cancelled', undefined, acc.text);
    return { text, calls: calls.filter(c => c && c.name), finish };
  }

  // the browser encodes it: no string building, so no argument-count or stack limits on large images
  const dataUrl = blob =>
    new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result).replace(/^data:[^;,]*/, 'data:' + (blob.type || 'image/jpeg')));
      r.onerror = () => rej(err('image_rejected', 'could not read the image'));
      r.readAsDataURL(blob);
    });

  async function run(json, prompt, opts) {
    opts = opts || {};
    const signal = opts.signal,
      model = opts.modelTier === 'quick' && cfg.quickModel ? cfg.quickModel : cfg.model;
    if (signal && signal.aborted) throw err('cancelled');
    const tools = !json && Array.isArray(opts.tools) ? opts.tools : [];
    /** @type {any} */
    const base = { model };
    if (tools.length)
      base.tools = tools.map(t => ({
        type: 'function',
        function: { name: t.name, description: t.description || t.name, parameters: t.inputSchema || { type: 'object', properties: {} } },
      }));
    const images = opts.images ? (Array.isArray(opts.images) ? opts.images : [opts.images]) : [];
    const content = [];
    content.push({ type: 'text', text: typeof prompt === 'string' ? prompt : JSON.stringify(prompt) });
    for (const im of images) content.push({ type: 'image_url', image_url: { url: await dataUrl(im) } });
    /** @type {any[]} */
    const messages = [];
    if (json) messages.push({ role: 'system', content: JSON_SYSTEM });
    messages.push({ role: 'user', content: images.length ? content : content[0].text });
    const acc = { text: '' };
    let last = '',
      truncated = false;
    for (let round = 0; ; round++) {
      const turnStart = acc.text.length;
      const res = await stream(Object.assign({}, base, { messages }), signal, opts.onText, acc);
      if (res.finish === 'content_filter') throw err('refused', 'content filter', acc.text);
      if (res.text.trim()) last = res.text;
      truncated = res.finish === 'length';
      if (!res.calls.length || round >= MAX_ROUNDS || truncated) break;
      if (acc.text.length > turnStart && !/\s$/.test(acc.text)) acc.text += '\n';
      const calls = res.calls.map((c, i) => Object.assign(c, { id: c.id || 'call_' + round + '_' + i }));
      messages.push({
        role: 'assistant',
        content: res.text || null,
        tool_calls: calls.map(c =>
          Object.assign({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args || '{}' } }, c.extra ? { extra_content: c.extra } : {}),
        ),
      });
      for (const c of calls) {
        if (signal && signal.aborted) throw err('cancelled', undefined, acc.text);
        const t = tools.find(x => x.name === c.name);
        let out;
        if (!t) out = 'Error: no tool named ' + c.name;
        else {
          /** @type {any} */
          let input;
          try {
            input = c.args ? JSON.parse(c.args) : {};
          } catch (e) {
            input = null;
          }
          if (!input || typeof input !== 'object') out = 'INVALID_JSON: the arguments did not parse. Send them again.';
          else
            try {
              const v = await t.execute(input, { signal: signal || new AbortController().signal });
              out = typeof v === 'string' ? v : v === undefined ? 'Done.' : JSON.stringify(v);
            } catch (e) {
              if (signal && signal.aborted) throw err('cancelled', undefined, acc.text);
              out = 'Error: ' + ((e && /** @type {any} */ (e).message) || String(e));
            }
        }
        messages.push({ role: 'tool', tool_call_id: c.id, content: out });
      }
    }
    if (json) {
      const v = parseJSON(last);
      if (v === undefined) throw err('invalid_json', 'not JSON', last.slice(0, 400));
      return v;
    }
    if (!last.trim() && !acc.text.trim()) throw err('empty_completion');
    return { text: last || acc.text, truncated, modelTierApplied: model === cfg.model ? 'default' : 'quick' };
  }

  const f = (prompt, opts) => run(false, prompt, opts);
  f.json = (prompt, opts) => run(true, prompt, opts);
  f.limits = async () => ({
    maxPromptBytes: 1000000,
    images: { maxCount: 4, maxInputBytes: 5000000, mediaTypes: ['image/jpeg', 'image/png', 'image/webp'] },
    tools: { maxCount: 64 },
  });
  f.viaKey = true;
  return f;
}

// checks the address and key by listing the models; returns their ids, or why it failed
export async function listModels(base, key, signal) {
  let r;
  try {
    r = await fetch(join(base, '/models'), { signal, headers: key ? { authorization: 'Bearer ' + key } : {} });
  } catch (e) {
    return { ok: false, code: 'offline' };
  }
  if (!r.ok) {
    let msg = '';
    try {
      msg = errorMessage(await r.json());
    } catch (e) {}
    return { ok: false, code: keyRefused(r.status, msg) ? 'key_rejected' : r.status === 403 ? 'key_forbidden' : 'upstream_error', status: r.status };
  }
  /** @type {string[]} */
  let ids = [];
  try {
    const j = await r.json();
    ids = (Array.isArray(j && j.data) ? j.data : Array.isArray(j && j.models) ? j.models : [])
      .filter(m => {
        if (!m || typeof m !== 'object') return !!m;
        // where the list says what a model takes (OpenRouter), keep those that read images and call tools
        const inp = m.architecture && m.architecture.input_modalities;
        if (Array.isArray(inp) && !inp.includes('image')) return false;
        if (Array.isArray(m.supported_parameters) && !m.supported_parameters.includes('tools')) return false;
        return true;
      })
      .map(m => String((m && typeof m === 'object' ? m.id || m.name : m) || '').replace(/^models\//, ''))
      .filter(id => id && !NOT_CHAT.test(id))
      .sort();
  } catch (e) {}
  return { ok: true, models: ids };
}
