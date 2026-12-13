// Offers Vignette's editing tools to any AI agent through WebMCP (document.modelContext).
// Loads only when the page is served from this machine (localhost), so the claude.ai copy is unaffected.
// Agents outside the browser (Claude Code, Claude Desktop, Cursor...) reach the tools through the local relay:
// see AGENTS.md. Files come from and go to the folders that serve.mjs was given, never arbitrary paths.
(() => {
  'use strict';
  if (!/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) return;
  const here = document.currentScript && document.currentScript.src ? document.currentScript.src : location.href;
  const root = new URL('../', here);
  const params = new URLSearchParams(location.search);
  const relayPort = params.get('relay') || '9333';

  const load = src => new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = src;
    s.onload = res; s.onerror = () => rej(new Error('could not load ' + src));
    document.head.appendChild(s);
  });
  const text = v => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v) }] });
  const fail = e => ({ content: [{ type: 'text', text: 'Error: ' + ((e && e.message) || String(e)) }], isError: true });
  const blobB64 = b => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(b); });
  const clampInt = (v, lo, hi, d) => { v = Math.round(Number(v)); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
  const api = async (path, init) => {
    const r = await fetch(new URL(path, root), init);
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error || ('HTTP ' + r.status));
    return body;
  };

  async function start() {
    const A = window.__vignetteAgent;
    if (!A) { console.warn('[vignette-agent] editor hooks missing; tools not offered'); return; }
    if (!document.modelContext) await load(new URL('lib/webmcp/global/index.iife.js', root).href);
    const mc = document.modelContext;
    if (!mc || typeof mc.registerTool !== 'function') { console.warn('[vignette-agent] WebMCP unavailable'); return; }
    try { await A.ready(); } catch (e) {}

    // one call at a time; a hidden tab gets no animation frames, so animations are skipped while it is hidden
    let chain = Promise.resolve();
    const serial = fn => args => { const run = chain.then(async () => {
      const hidden = document.hidden; if (hidden) A.setInstant(true);
      try { return await fn(args || {}); } finally { if (hidden) A.setInstant(false); }
    }); chain = run.catch(() => {}); return run; };
    const needPhoto = () => { if (!A.current()) throw new Error('no photo is open; call open_photo first'); };
    const steps = [];
    const log = s => { steps.push(s); if (steps.length > 50) steps.shift(); };

    const tools = [];
    // the editor's own tools, unchanged: validated, animated, each step lands in History (labelled "Claude: ...")
    for (const t of A.tools(log)) {
      tools.push({
        name: t.name, description: t.description, inputSchema: t.inputSchema,
        annotations: t.name === 'get_photo_state' ? { readOnlyHint: true } : undefined,
        execute: serial(async args => { try { needPhoto(); return text(await t.execute(args, { signal: new AbortController().signal })); } catch (e) { return fail(e); } })
      });
    }
    tools.push({
      name: 'list_photos',
      description: 'Lists the photos in the photos folder that the local server shares (JPEG, PNG, WebP, TIFF, HEIC/HEIF and camera RAW files), with paths to pass to open_photo.',
      inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true },
      execute: serial(async () => { try { return text(await api('api/photos')); } catch (e) { return fail(e); } })
    });
    tools.push({
      name: 'open_photo',
      description: 'Opens a photo from the photos folder in the editor (RAW files are developed) and makes it the current photo. path is relative to the photos folder, as list_photos gives it.',
      inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Path relative to the photos folder' } }, required: ['path'] },
      execute: serial(async ({ path }) => {
        try {
          if (typeof path !== 'string' || !path) throw new Error('path is required');
          const rel = path.split('/').map(encodeURIComponent).join('/');
          const r = await fetch(new URL('photos/' + rel, root)); if (!r.ok) throw new Error(r.status === 404 ? 'no such photo: ' + path : 'HTTP ' + r.status);
          const blob = await r.blob(), name = path.split('/').pop();
          await A.open([new File([blob], name, { type: blob.type || '' })]);
          const cur = A.current();
          if (!cur || cur.name !== name.replace(/\.[a-z0-9]+$/i, '')) throw new Error('the editor could not open ' + path);
          return text({ opened: path, ...cur });
        } catch (e) { return fail(e); }
      })
    });
    tools.push({
      name: 'get_preview',
      description: 'Returns the current edit as a JPEG image so you can see it. long_edge is the size in pixels of the longer side (256 to 2048, default 1024).',
      inputSchema: { type: 'object', properties: { long_edge: { type: 'number' } } }, annotations: { readOnlyHint: true },
      execute: serial(async ({ long_edge }) => {
        try {
          needPhoto();
          const blob = await A.preview(clampInt(long_edge, 256, 2048, 1024));
          return { content: [{ type: 'image', data: await blobB64(blob), mimeType: blob.type || 'image/jpeg' }, { type: 'text', text: JSON.stringify({ ...A.current(), bytes: blob.size }) }] };
        } catch (e) { return fail(e); }
      })
    });
    tools.push({
      name: 'export_photo',
      description: 'Renders the current edit at full quality and saves it in the exports folder. format: jpg (default), png or webp. quality 1..100 (default 92, not used by png). long_edge limits the longer side in pixels; omit for full size. name is the file name without folder; the extension follows the format. An existing file is never overwritten.',
      inputSchema: { type: 'object', properties: { name: { type: 'string' }, format: { type: 'string', enum: ['jpg', 'png', 'webp'] }, quality: { type: 'number' }, long_edge: { type: 'number' } } },
      execute: serial(async ({ name, format, quality, long_edge }) => {
        try {
          needPhoto();
          const fmt = ['jpg', 'png', 'webp'].includes(format) ? format : 'jpg';
          const o = { fmt, q: clampInt(quality, 1, 100, 92) }; if (long_edge != null) o.long = clampInt(long_edge, 16, 16384, undefined);
          const r = await A.render(o);
          const base = String(name || A.current().name || 'export').replace(/\.[a-z0-9]{2,5}$/i, '');
          const saved = await api('api/exports?name=' + encodeURIComponent(base + '.' + r.fmt), { method: 'POST', body: r.blob, headers: { 'content-type': r.blob.type || 'application/octet-stream' } });
          return text({ saved: saved.path, width: r.w, height: r.h, format: r.fmt, bytes: r.blob.size });
        } catch (e) { return fail(e); }
      })
    });

    for (const t of tools) {
      try { await mc.registerTool(t); } catch (e) { console.warn('[vignette-agent] could not register ' + t.name, e); }
    }
    // the page side of @mcp-b/webmcp-local-relay: forwards the tools to agents on this machine
    const s = document.createElement('script');
    s.src = new URL('lib/webmcp/relay/embed.js', root).href; s.dataset.relayPort = relayPort;
    document.body.appendChild(s);
    window.__vignetteAgentTools = tools.map(t => t.name);
  }
  const go = () => start().catch(e => console.warn('[vignette-agent]', e));
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go); else go();
})();
