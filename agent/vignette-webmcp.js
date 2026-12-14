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
      name: 'add_layer',
      description: 'Adds a photo from the photos folder as an image layer over the current photo (a Photoshop-style layer: blend mode, opacity, placement and a mask), covering the frame. preset sets it up in one step: ' + A.layerPresets().map(p => p.id + ' (' + p.name + ': ' + p.tip + ')').join('; ') + '. Or give blend (' + A.layerBlends().join(', ') + '), opacity 0..100 and mask (none, subject, sky, linear, radial, luminance, color). Change it afterwards with update_layer, using the index this returns.',
      inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Path relative to the photos folder, as list_photos gives it' }, preset: { type: 'string', enum: A.layerPresets().map(p => p.id) }, blend: { type: 'string', enum: A.layerBlends() }, opacity: { type: 'number' }, mask: { type: 'string', enum: ['none', 'subject', 'sky', 'linear', 'radial', 'luminance', 'color'] } }, required: ['path'] },
      execute: serial(async ({ path, preset, blend, opacity, mask }) => {
        try {
          needPhoto();
          if (typeof path !== 'string' || !path) throw new Error('path is required');
          const r = await fetch(new URL('photos/' + path.split('/').map(encodeURIComponent).join('/'), root)); if (!r.ok) throw new Error(r.status === 404 ? 'no such photo: ' + path : 'HTTP ' + r.status);
          const blob = await r.blob(), layer = await A.addLayer(new File([blob], path.split('/').pop(), { type: blob.type || '' }), { preset, blend, opacity, mask });
          if (!layer) throw new Error('the editor could not add ' + path + ' as a layer');
          return text({ added: path, layer });
        } catch (e) { return fail(e); }
      })
    });
    tools.push({
      name: 'stack_photos',
      description: 'Reduces noise by stacking several shots of the same scene: they are lined up on one of them (shift, rotation and scale, so handheld bursts work) and merged pixel by pixel, so random noise falls by about the square root of the number of shots (4 shots: half). The result is added as a new 16-bit photo and opened, ready to edit; the originals are not changed. paths: 2 to 16 photos from the photos folder, as list_photos gives them, all the same shape. method: robust (default: averages where the shots agree and keeps the reference where something moved, so no ghosts), median (removes things that pass through fewer than half of the shots, such as people; best with 5 or more) or mean (plain average, for a tripod and a still scene). reference: one of the paths to line up on and to take moving things from; omit to use the sharpest. Returns how each shot was lined up, which were left out and why, and the noise before and after. scale: 1 (default) keeps the size of one shot; 1.5 or 2 is multi-frame super-resolution (Wronski et al. 2019): the shots of a handheld burst are lined up to a fraction of a pixel and merged onto a 1.5x or 2x finer grid, which recovers detail and removes moiré that no single shot has, as well as noise (best with 8 or more handheld shots of a still scene; method is ignored, as it has its own ghost-free merge). It returns the output size, how much of each shot was kept, and whether the GPU (webgl2) or JavaScript did the merge.',
      inputSchema: { type: 'object', properties: { paths: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 16 }, method: { type: 'string', enum: ['robust', 'median', 'mean'] }, reference: { type: 'string' }, scale: { type: 'number', enum: [1, 1.5, 2] } }, required: ['paths'] },
      execute: serial(async ({ paths, method, reference, scale }) => {
        try {
          if (!Array.isArray(paths) || paths.length < 2 || paths.length > 16 || paths.some(p => typeof p !== 'string' || !p)) throw new Error('paths must list 2 to 16 photos');
          if (reference != null && paths.indexOf(reference) < 0) throw new Error('reference must be one of paths');
          if (scale != null && ![1, 1.5, 2].includes(+scale)) throw new Error('scale must be 1, 1.5 or 2');
          // each original is checked now but read only when its turn to be decoded comes, so at most one is held at a time
          const files = [];
          for (const path of paths) {
            const url = new URL('photos/' + path.split('/').map(encodeURIComponent).join('/'), root), h = await fetch(url, { method: 'HEAD' });
            if (!h.ok) throw new Error(h.status === 404 ? 'no such photo: ' + path : 'HTTP ' + h.status);
            files.push({ name: path.split('/').pop(), get: async () => { const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status); const b = await r.blob(); return new File([b], path.split('/').pop(), { type: b.type || '' }); } });
          }
          const out = await A.stack(files, { method, scale: scale != null ? +scale : undefined, ref: reference != null ? paths.indexOf(reference) : undefined });
          const R = out.report, sr = R.scale > 1;
          return text({ opened: out.photo, method: R.method, scale: sr ? R.scale : undefined, size: sr ? [R.out_width, R.out_height] : undefined, backend: R.backend, reference: R.frames[R.reference].name, reference_chosen: R.reference_chosen,
            used: R.used, noise_before: R.noise_before, noise_after: R.noise_after, noise_reduction: R.noise_reduction, reference_only: R.reference_only, skipped: out.skipped.length ? out.skipped : undefined,
            frames: R.frames.map(f => ({ name: f.name, used: f.used, reference: f.reference || undefined, why_left_out: f.why_left_out, match: f.match, shift_px: f.shift_px, rotation_deg: f.rotation_deg, scale: f.scale, kept: f.kept, local_shift_px_max: f.local_shift_px_max })), ms: R.ms });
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
