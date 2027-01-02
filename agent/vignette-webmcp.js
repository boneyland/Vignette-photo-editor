// Offers Vignette's editing tools to AI agents, three ways:
//  - served from this machine (localhost): over WebMCP (modelContext) and the local relay, for agents on this
//    machine (Claude Code, Claude Desktop, Cursor...). Files come from and go to the folders that serve.mjs was given.
//  - anywhere a hosted relay is known: over a WebSocket to relay/server.mjs, which remote agents (Claude on the web,
//    desktop and mobile, Claude Code) reach as an MCP server. A deployment names its relay in relay.json (render.yaml
//    writes it), and the tab then gets a private session of its own with no setup: an agent signs in with OAuth and
//    the pairing code shown under More > Agent relay. A relay set by hand there (address and token) is used instead.
//  - anywhere, in a browser with WebMCP built in: registered with modelContext for the browser's own agent. Browsers
//    disagree on where it lives (newer builds: document.modelContext; older ones, such as Opera with the WebMCP flag:
//    navigator.modelContext), so the tools go on both, once each.
// See docs/hosting.md. Off localhost with none of these, nothing loads, so the claude.ai copy is unaffected.
// A module, imported by js/main.js after the editor: it takes the editor's hooks from js/ui/agent-hooks.js.
import { agentHooks } from '../js/ui/agent-hooks.js';
import { agentLinks } from '../js/core/agent-links.js';

(() => {
  'use strict';
  const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  const RELAY_KEY = 'lumens.agentRelay'; // { url, token }, written by the Agent relay dialog in js/ui/actions.js
  const OFF_KEY = 'lumens.agentRelayOff'; // 'true': do not connect to the deployment's relay by itself
  const SESSION_KEY = 'lumens.relaySession'; // this browser's private session secret on the deployment's relay
  const readRelay = () => {
    try {
      const v = JSON.parse(localStorage.getItem(RELAY_KEY) || 'null');
      return v && typeof v.url === 'string' && typeof v.token === 'string' && v.url.trim() && v.token.trim()
        ? { url: v.url.trim(), token: v.token.trim() }
        : null;
    } catch (e) {
      return null;
    }
  };
  // the browser's own WebMCP, looked up before the polyfill can add one: document.modelContext (current spec) and/or
  // navigator.modelContext (earlier builds). Either one counts as built in.
  const NATIVE_DOC = document.modelContext || null;
  const NATIVE_NAV = (typeof navigator !== 'undefined' && navigator.modelContext) || null;
  const NATIVE = !!(NATIVE_DOC || NATIVE_NAV);
  const here = import.meta.url;
  const root = new URL('../', here);
  const params = new URLSearchParams(location.search);
  const relayPort = params.get('relay') || '9333';

  const load = src =>
    new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = res;
      s.onerror = () => rej(new Error('could not load ' + src));
      document.head.appendChild(s);
    });
  const text = v => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v) }] });
  const fail = e => ({ content: [{ type: 'text', text: 'Error: ' + ((e && e.message) || String(e)) }], isError: true });
  const blobB64 = b =>
    new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result).split(',')[1]);
      r.onerror = rej;
      r.readAsDataURL(b);
    });
  const clampInt = (v, lo, hi, d) => {
    v = Math.round(Number(v));
    return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;
  };
  const api = async (path, init) => {
    const r = await fetch(new URL(path, root), init);
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error || 'HTTP ' + r.status);
    return body;
  };
  // a download's file name without its extension, by the rule serve.mjs has for exports: letters and digits of any
  // script kept, nothing invisible, at most 120 characters and 240 UTF-8 bytes
  const downloadStem = s => {
    let out = '',
      chars = 0,
      bytes = 0;
    for (const c of s.normalize('NFC').replace(/(?:[^\p{L}\p{M}\p{N}_ .()-]|\p{Default_Ignorable_Code_Point})+/gu, '_')) {
      bytes += new TextEncoder().encode(c).length;
      if (++chars > 120 || bytes > 240) break;
      out += c;
    }
    return out;
  };
  // the photos and exports folders exist only where serve.mjs serves the page (not on a static host such as Render).
  // serve.mjs answers api/photos in JSON even when listing fails; a static host answers 404 in HTML.
  const hasFolders = async () => {
    try {
      const r = await fetch(new URL('api/photos', root), { method: 'GET', cache: 'no-store' });
      return /json/.test(r.headers.get('content-type') || '');
    } catch (e) {
      return false;
    }
  };

  /** @type {Promise<any[]> | null} */
  let toolsP = null;
  const getTools = () => toolsP || (toolsP = buildTools());
  async function buildTools() {
    const A = agentHooks;
    if (!A) throw new Error('editor hooks missing; tools not offered');
    try {
      await A.ready();
    } catch (e) {}
    const folders = await hasFolders();

    // one call at a time; a hidden tab gets no animation frames, so animations are skipped while it is hidden
    let chain = Promise.resolve();
    // ctx.cancelled(): the hosted relay gave up on the call (timeout, the agent cancelled, or the connection it came over has
    // ended), so skip it if not yet started
    const serial = fn => (args, ctx) => {
      const run = chain.then(async () => {
        if (ctx && ctx.cancelled && ctx.cancelled()) return fail(new Error('cancelled'));
        const hidden = document.hidden;
        if (hidden) A.setInstant(true);
        try {
          return await fn(args || {});
        } finally {
          if (hidden) A.setInstant(false);
        }
      });
      chain = run.catch(() => {});
      return run;
    };
    const needPhoto = () => {
      if (!A.current()) throw new Error(folders ? 'no photo is open; call open_photo first' : 'no photo is open in the editor; ask the user to open one');
    };
    const steps = [];
    const log = s => {
      steps.push(s);
      if (steps.length > 50) steps.shift();
    };

    const tools = [];
    // the editor's own tools, unchanged: validated, animated, each step lands in History (labelled "Claude: ...")
    for (const t of A.tools(log)) {
      tools.push({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
        annotations: t.name === 'get_photo_state' ? { readOnlyHint: true } : undefined,
        execute: serial(async args => {
          try {
            needPhoto();
            return text(await t.execute(args, { signal: new AbortController().signal }));
          } catch (e) {
            return fail(e);
          }
        }),
      });
    }
    tools.push({
      name: 'list_photos',
      description:
        'Lists the photos in the photos folder that the local server shares (JPEG, PNG, WebP, TIFF, HEIC/HEIF, SVG and camera RAW files), with paths to pass to open_photo.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: serial(async () => {
        try {
          return text(await api('api/photos'));
        } catch (e) {
          return fail(e);
        }
      }),
    });
    tools.push({
      name: 'open_photo',
      description:
        'Opens a photo from the photos folder in the editor (RAW files are developed) and makes it the current photo. path is relative to the photos folder, as list_photos gives it.',
      inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Path relative to the photos folder' } }, required: ['path'] },
      execute: serial(async ({ path }) => {
        try {
          if (typeof path !== 'string' || !path) throw new Error('path is required');
          const rel = path.split('/').map(encodeURIComponent).join('/');
          const r = await fetch(new URL('photos/' + rel, root));
          if (!r.ok) throw new Error(r.status === 404 ? 'no such photo: ' + path : 'HTTP ' + r.status);
          const blob = await r.blob(),
            name = String(path.split('/').pop());
          await A.open([new File([blob], name, { type: blob.type || '' })]);
          const cur = A.current();
          if (!cur || cur.name !== name.replace(/\.[a-z0-9]+$/i, '')) throw new Error('the editor could not open ' + path);
          return text({ opened: path, ...cur });
        } catch (e) {
          return fail(e);
        }
      }),
    });
    tools.push({
      name: 'add_layer',
      description:
        'Adds a photo from the photos folder as an image layer over the current photo (a Photoshop-style layer: blend mode, opacity, placement and a mask), covering the frame. preset sets it up in one step: ' +
        A.layerPresets()
          .map(p => p.id + ' (' + p.name + ': ' + p.tip + ')')
          .join('; ') +
        '. Or give blend (' +
        A.layerBlends().join(', ') +
        '; behind puts it under the picture, so it shows only where that is transparent), opacity 0..100 and mask (none, subject, sky, linear, radial, luminance, color). Change it afterwards with update_layer, using the index this returns.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Path relative to the photos folder, as list_photos gives it' },
          preset: { type: 'string', enum: A.layerPresets().map(p => p.id) },
          blend: { type: 'string', enum: A.layerBlends() },
          opacity: { type: 'number' },
          mask: { type: 'string', enum: ['none', 'subject', 'sky', 'linear', 'radial', 'luminance', 'color'] },
        },
        required: ['path'],
      },
      execute: serial(async ({ path, preset, blend, opacity, mask }) => {
        try {
          needPhoto();
          if (typeof path !== 'string' || !path) throw new Error('path is required');
          const on = A.photo(),
            r = await fetch(new URL('photos/' + path.split('/').map(encodeURIComponent).join('/'), root));
          if (!r.ok) throw new Error(r.status === 404 ? 'no such photo: ' + path : 'HTTP ' + r.status);
          const blob = await r.blob(),
            layer = await A.addLayer(new File([blob], String(path.split('/').pop()), { type: blob.type || '' }), { preset, blend, opacity, mask, on });
          if (!layer) {
            if (A.photo() !== on) throw new Error(path + ' was not added: another photo was opened meanwhile');
            throw new Error('the editor could not add ' + path + ' as a layer');
          }
          // addLayer keeps the layer when its mask cannot be made: say so, or it looks as if the mask were there
          const want = mask || (A.layerPresets().find(p => p.id === preset) || {}).mask;
          return text({
            added: path,
            layer,
            ...(want && want !== 'none' && !layer.mask
              ? { note: 'the ' + want + ' mask could not be made (none found, or no room for another mask); the layer has no mask' }
              : {}),
          });
        } catch (e) {
          return fail(e);
        }
      }),
    });
    tools.push({
      name: 'stack_photos',
      description:
        'Reduces noise by stacking several shots of the same scene: they are lined up on one of them (shift, rotation and scale, so handheld bursts work) and merged pixel by pixel, so random noise falls by about the square root of the number of shots (4 shots: half). The result is added as a new 16-bit photo and opened, ready to edit; the originals are not changed. paths: 2 to 16 photos from the photos folder, as list_photos gives them, all the same shape. method: robust (default: averages where the shots agree and keeps the reference where something moved, so no ghosts), median (removes things that pass through fewer than half of the shots, such as people; best with 5 or more) or mean (plain average, for a tripod and a still scene). reference: one of the paths to line up on and to take moving things from; omit to use the sharpest. Returns how each shot was lined up, which were left out and why, and the noise before and after. scale: 1 (default) keeps the size of one shot; 1.5 or 2 is multi-frame super-resolution (Wronski et al. 2019): the shots of a handheld burst are lined up to a fraction of a pixel and merged onto a 1.5x or 2x finer grid, which recovers detail and removes moiré that no single shot has, as well as noise (best with 8 or more handheld shots of a still scene; method is ignored, as it has its own ghost-free merge). It returns the output size, how much of each shot was kept, and whether the GPU (webgl2) or JavaScript did the merge.',
      inputSchema: {
        type: 'object',
        properties: {
          paths: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 16 },
          method: { type: 'string', enum: ['robust', 'median', 'mean'] },
          reference: { type: 'string' },
          scale: { type: 'number', enum: [1, 1.5, 2] },
        },
        required: ['paths'],
      },
      execute: serial(async ({ paths, method, reference, scale }) => {
        try {
          if (!Array.isArray(paths) || paths.length < 2 || paths.length > 16 || paths.some(p => typeof p !== 'string' || !p))
            throw new Error('paths must list 2 to 16 photos');
          if (reference != null && paths.indexOf(reference) < 0) throw new Error('reference must be one of paths');
          if (scale != null && ![1, 1.5, 2].includes(+scale)) throw new Error('scale must be 1, 1.5 or 2');
          // each original is checked now but read only when its turn to be decoded comes, so at most one is held at a time
          const files = [];
          for (const path of paths) {
            const url = new URL('photos/' + path.split('/').map(encodeURIComponent).join('/'), root),
              h = await fetch(url, { method: 'HEAD' });
            if (!h.ok) throw new Error(h.status === 404 ? 'no such photo: ' + path : 'HTTP ' + h.status);
            files.push({
              name: path.split('/').pop(),
              get: async () => {
                const r = await fetch(url);
                if (!r.ok) throw new Error('HTTP ' + r.status);
                const b = await r.blob();
                return new File([b], path.split('/').pop(), { type: b.type || '' });
              },
            });
          }
          const out = await A.stack(files, {
            method,
            scale: scale != null ? +scale : undefined,
            ref: reference != null ? paths.indexOf(reference) : undefined,
          });
          const R = out.report,
            sr = R.scale > 1;
          return text({
            opened: out.photo,
            method: R.method,
            scale: sr ? R.scale : undefined,
            size: sr ? [R.out_width, R.out_height] : undefined,
            backend: R.backend,
            reference: R.frames[R.reference].name,
            reference_chosen: R.reference_chosen,
            used: R.used,
            noise_before: R.noise_before,
            noise_after: R.noise_after,
            noise_reduction: R.noise_reduction,
            reference_only: R.reference_only,
            skipped: out.skipped.length ? out.skipped : undefined,
            frames: R.frames.map(f => ({
              name: f.name,
              used: f.used,
              reference: f.reference || undefined,
              why_left_out: f.why_left_out,
              match: f.match,
              shift_px: f.shift_px,
              rotation_deg: f.rotation_deg,
              scale: f.scale,
              kept: f.kept,
              local_shift_px_max: f.local_shift_px_max,
            })),
            ms: R.ms,
          });
        } catch (e) {
          return fail(e);
        }
      }),
    });
    tools.push({
      name: 'set_instant',
      description:
        "Turns instant mode on or off for this editor tab. Off (the default), each editing step animates its sliders and lasts at least about a second so a person watching can follow it; on, steps apply at once with no animation, which suits batch work or a headless browser. The page address can start it on with ?instant=1. It lasts until changed or the page reloads; the system's reduced-motion setting keeps it on. Returns the mode now in force.",
      inputSchema: { type: 'object', properties: { on: { type: 'boolean', description: 'true for instant, false for animated steps' } }, required: ['on'] },
      execute: serial(async ({ on }) => {
        try {
          if (typeof on !== 'boolean') throw new Error('on must be true or false');
          return text(A.instantMode(on));
        } catch (e) {
          return fail(e);
        }
      }),
    });
    tools.push({
      name: 'get_preview',
      description:
        'Returns the current edit as a JPEG image so you can see it. long_edge is the size in pixels of the longer side (256 to 2048, default 1024).',
      inputSchema: { type: 'object', properties: { long_edge: { type: 'number' } } },
      annotations: { readOnlyHint: true },
      execute: serial(async ({ long_edge }) => {
        try {
          needPhoto();
          const cur = A.current(), // before the render: another photo may be open after it
            blob = await A.preview(clampInt(long_edge, 256, 2048, 1024));
          return {
            content: [
              { type: 'image', data: await blobB64(blob), mimeType: blob.type || 'image/jpeg' },
              { type: 'text', text: JSON.stringify({ ...cur, bytes: blob.size }) },
            ],
          };
        } catch (e) {
          return fail(e);
        }
      }),
    });
    tools.push({
      name: 'export_photo',
      description: folders
        ? 'Renders the current edit at full quality and saves it in the exports folder. format: jpg (default), png, webp or tif. quality 1..100 (default 92, not used by png or tif). bit_depth 16 makes a 16-bit png (tif is always 16-bit): no frame, date or text is drawn on it. long_edge limits the longer side in pixels; omit for full size. name is the file name without folder; the extension follows the format. An existing file is never overwritten.'
        : 'Renders the current edit at full quality and downloads it in the browser of the user who has the editor open (to their Downloads folder; the browser may ask them to allow it). format: jpg (default), png, webp or tif. quality 1..100 (default 92, not used by png or tif). bit_depth 16 makes a 16-bit png (tif is always 16-bit): no frame, date or text is drawn on it. long_edge limits the longer side in pixels; omit for full size. name is the file name; the extension follows the format.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          format: { type: 'string', enum: ['jpg', 'png', 'webp', 'tif'] },
          bit_depth: { type: 'number', enum: [8, 16] },
          quality: { type: 'number' },
          long_edge: { type: 'number' },
        },
      },
      execute: serial(async ({ name, format, quality, long_edge, bit_depth }) => {
        try {
          needPhoto();
          const norm = String(format || 'jpg').toLowerCase(),
            fmt = ['jpg', 'png', 'webp', 'tif'].includes(norm) ? norm : norm === 'tiff' ? 'tif' : 'jpg';
          const o = { fmt, q: clampInt(quality, 1, 100, 92), depth: fmt === 'tif' || Number(bit_depth) === 16 ? 16 : 8 };
          if (long_edge != null) o.long = clampInt(long_edge, 16, 16384, undefined);
          // before the render, as in get_preview; an extension has a letter in it, so "Trip 10.30" keeps its .30
          const base = String(name || A.current()?.name || 'export').replace(/\.(?=[a-z0-9]*[a-z])[a-z0-9]{2,5}$/i, '');
          const r = await A.render(o);
          const notes = [
              r.fromCopy && 'the original could not be read, so this was enlarged from the smaller working copy',
              r.uncleaned && 'the impulse noise or halftone clean-up failed, so this was exported without it',
            ].filter(Boolean),
            note = notes.length ? { note: notes.join('; ') } : {};
          if (!folders) {
            const file = downloadStem(base) + '.' + r.fmt,
              a = document.createElement('a'),
              u = URL.createObjectURL(r.blob);
            a.href = u;
            a.download = file;
            a.hidden = true;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(u), 60000);
            return text({ downloaded: file, width: r.w, height: r.h, format: r.fmt, bytes: r.blob.size, ...note });
          }
          const saved = await api('api/exports?name=' + encodeURIComponent(base + '.' + r.fmt), {
            method: 'POST',
            body: r.blob,
            headers: { 'content-type': r.blob.type || 'application/octet-stream' },
          });
          return text({ saved: saved.path, width: r.w, height: r.h, format: r.fmt, bytes: r.blob.size, ...note });
        } catch (e) {
          return fail(e);
        }
      }),
    });
    // without serve.mjs there is no photos folder: the agent edits the photo that is open in the tab
    return folders ? tools : tools.filter(t => !['list_photos', 'open_photo', 'add_layer', 'stack_photos'].includes(t.name));
  }

  // ---- WebMCP: the local relay (localhost) and browsers with WebMCP built in ----
  // The polyfill (@mcp-b/global) puts a document.modelContext on the page that hands each tool to the browser's own
  // document.modelContext when there is one, and offers it over MCP to extensions (Claude in Chrome) and the local
  // relay. navigator.modelContext is a separate object in older builds, so the tools are registered there too, unless
  // it is the object already given them.
  let webmcpLoaded = false;
  async function startWebMCP(tools) {
    if (!webmcpLoaded) {
      try {
        await load(new URL('lib/webmcp/global/index.iife.js', root).href);
      } catch (e) {
        if (!NATIVE) throw e;
        console.warn('[vignette-agent]', e.message);
      } // the browser's own still works
      webmcpLoaded = true;
    }
    const doc = document.modelContext || null;
    const done = new Set();
    const register = async (mc, where) => {
      if (!mc || done.has(mc)) return 0;
      done.add(mc);
      let n = 0;
      if (typeof mc.registerTool === 'function') {
        for (const t of tools) {
          try {
            await mc.registerTool(t);
            n++;
          } catch (e) {
            console.warn('[vignette-agent] could not register ' + t.name + ' on ' + where, e);
          }
        }
      } else if (typeof mc.provideContext === 'function') {
        // the earliest drafts: all tools at once
        try {
          await mc.provideContext({ tools });
          n = tools.length;
        } catch (e) {
          console.warn('[vignette-agent] could not provide the tools on ' + where, e);
        }
      }
      return n;
    };
    const onDoc = await register(doc, 'document.modelContext');
    // the polyfill passes its tools on to the native document.modelContext, so that one is already served
    if (doc && doc !== NATIVE_DOC && NATIVE_DOC) done.add(NATIVE_DOC);
    const nav = navigator.modelContext || NATIVE_NAV;
    const onNav = await register(nav, 'navigator.modelContext');
    // no navigator.modelContext at all: show the same object there, for agents that only look on navigator
    if (!nav && doc) {
      try {
        Object.defineProperty(navigator, 'modelContext', { value: doc, configurable: true, enumerable: true });
      } catch (e) {}
    }
    if (!onDoc && !onNav) console.warn('[vignette-agent] WebMCP unavailable');
    agentLinks.info = { native: { document: !!NATIVE_DOC, navigator: !!NATIVE_NAV }, document: onDoc, navigator: onNav || (!nav && doc ? onDoc : 0) };
    if (!LOCAL) return;
    // the page side of @mcp-b/webmcp-local-relay: forwards the tools to agents on this machine
    const s = document.createElement('script');
    s.src = new URL('lib/webmcp/relay/embed.js', root).href;
    s.dataset.relayPort = relayPort;
    document.body.appendChild(s);
  }

  // ---- the hosted relay (relay/server.mjs): one WebSocket, a private session or paired by token ----
  // page -> relay: hello { session | token, tabId, title, url, tools }, tools/changed, result { callId, result }, ping
  // relay -> page: hello/accepted { session, code }, hello/rejected { reason, message }, replaced, code { code } (a new pairing
  //   code after one was used), authorized { client }, invoke { callId, toolName, args }, cancel, pong
  const R = {
    ws: /** @type {WebSocket | null} */ (null),
    state: 'off',
    message: '',
    url: '',
    mcpUrl: '',
    code: '',
    mode: '',
    auto: /** @type {string | null} */ (''),
    tries: 0,
    timer: 0,
    ping: 0,
    gen: 0,
    notBefore: 0, // the relay asked for a pause: no reconnect by itself until then
    replaced: false, // another tab took over; the dialog offers Reconnect
  };
  // the deployment's relay, from relay.json next to the page ({ "url": "https://…" }); '' when there is none
  let autoUrl = null;
  async function findAuto() {
    if (autoUrl !== null) return autoUrl;
    try {
      const r = await fetch(new URL('relay.json', root), { cache: 'no-cache' });
      const j = r.ok ? await r.json() : null;
      autoUrl = j && typeof j.url === 'string' && /^https?:\/\//.test(j.url.trim()) ? j.url.trim() : '';
    } catch (e) {
      R.auto = '';
      return '';
    } // offline or the host is not answering: not known yet, ask again at the next connect (the 'online' event triggers one)
    R.auto = autoUrl;
    return autoUrl;
  }
  // where localStorage is blocked, the setting and the secret last as long as the page
  let memOff = /** @type {boolean | null} */ (null),
    memSecret = '';
  const autoOff = () => {
    if (memOff !== null) return memOff;
    try {
      return localStorage.getItem(OFF_KEY) === 'true';
    } catch (e) {
      return false;
    }
  };
  const newSecret = () => {
    const b = crypto.getRandomValues(new Uint8Array(32));
    return btoa(String.fromCharCode(...b))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  };
  function sessionSecret(fresh) {
    let v = memSecret;
    try {
      v = v || localStorage.getItem(SESSION_KEY) || '';
    } catch (e) {}
    if (fresh || !/^[\w-]{32,128}$/.test(v)) {
      v = newSecret();
      try {
        localStorage.setItem(SESSION_KEY, v);
        memSecret = '';
      } catch (e) {
        memSecret = v;
      }
    }
    return v;
  }
  // what to connect to: the relay set by hand, else the deployment's own (unless turned off)
  const target = () => {
    const m = readRelay();
    if (m) return { url: m.url, token: m.token };
    return autoUrl && !autoOff() ? { url: autoUrl, session: sessionSecret() } : null;
  };
  const RETRY = [1000, 2000, 5000, 10000, 20000, 30000];
  // after a refusal that passes (too many connections, relay full): its limits count by the minute, and the tabs behind one
  // address should not all come back at once
  const pauseMs = () => 60000 + Math.random() * 30000;
  const PING_MS = 30000,
    MAX_QUIET = 2; // pings in a row with nothing heard back before the socket counts as dead
  const tabId = Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
  const setState = (state, message, notice) => {
    R.state = state;
    R.message = message || '';
    window.dispatchEvent(new CustomEvent('vignette-relay', { detail: { ...relayStatus(), notice } }));
  };
  const relayStatus = () => ({
    state: R.state,
    message: R.message,
    url: R.url,
    mcpUrl: R.mcpUrl,
    code: R.state === 'connected' ? R.code : '',
    mode: R.mode,
    auto: R.auto || '',
    autoOff: autoOff(),
    manual: !!readRelay(),
    replaced: R.replaced,
  });
  function socketUrl(u) {
    const x = new URL(/^[a-z]+:\/\//i.test(u) ? u : 'https://' + u);
    if (x.protocol === 'https:') x.protocol = 'wss:';
    else if (x.protocol === 'http:') x.protocol = 'ws:';
    if (!/^wss?:$/.test(x.protocol)) throw new Error('the relay address must start with https:// or wss://');
    if (x.protocol === 'ws:' && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(x.hostname))
      throw new Error('use https:// or wss:// for a relay on another machine');
    // the page always pairs on /page: also when the agent's address (/mcp or /mcp/<token>) was pasted
    x.pathname = '/page';
    x.search = '';
    x.hash = '';
    return x.href;
  }
  function disconnect(state, message) {
    R.gen++;
    clearTimeout(R.timer);
    clearInterval(R.ping);
    R.notBefore = 0;
    R.replaced = false;
    if (R.ws) {
      const w = R.ws;
      R.ws = null;
      try {
        w.close(1000, 'closed by the page');
      } catch (e) {}
    }
    setState(state || 'off', message);
  }
  async function connect() {
    disconnect('connecting');
    const gen = R.gen;
    await findAuto();
    if (gen !== R.gen) return;
    const cfg = target();
    R.code = '';
    R.mode = cfg ? (cfg.token ? 'owner' : 'private') : '';
    if (!cfg) return setState('off');
    let url;
    try {
      url = socketUrl(cfg.url);
    } catch (e) {
      return setState('error', e.message);
    }
    R.url = url;
    {
      const h = new URL(url);
      h.protocol = h.protocol === 'ws:' ? 'http:' : 'https:';
      h.pathname = '/mcp';
      R.mcpUrl = h.href;
    }
    // offline: wait for the 'online' event instead of retrying a socket that cannot open (a relay on this machine needs no network)
    if (navigator.onLine === false && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(new URL(url).hostname))
      return setState('waiting', 'You are offline. The agent relay reconnects when you are back online.');
    let tools;
    try {
      tools = await getTools();
    } catch (e) {
      return setState('error', e.message);
    }
    if (gen !== R.gen) return;
    const desc = tools.map(t => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: t.annotations }));
    let ws;
    try {
      ws = new WebSocket(url);
    } catch (e) {
      return setState('error', e.message);
    }
    R.ws = ws;
    let stop = false, // the token refused, or replaced: do not keep retrying
      quiet = 0, // pings sent since the relay was last heard
      unsent = 0; // bytes still waiting to go out at the last ping
    const inflight = new Set(),
      cancelled = new Set(); // callIds running here, and those the relay has given up on
    const send = m => {
      try {
        if (ws.readyState === 1) ws.send(JSON.stringify(m));
      } catch (e) {}
    };
    // the connection ended, or never began: try again after `pause` ms, or by the usual steps
    const lost = (message, pause) => {
      R.ws = null;
      clearInterval(R.ping);
      try {
        ws.close();
      } catch (e) {}
      const wait = pause || RETRY[Math.min(R.tries++, RETRY.length - 1)];
      if (pause) R.notBefore = Date.now() + pause;
      // a sleeping free Render service takes about a minute to wake: keep trying, quickly at first
      setState('waiting', message || (R.tries > 2 ? 'The relay is not answering yet (it may be waking up). Trying again.' : 'Connecting.'));
      R.timer = setTimeout(
        () => {
          if (gen === R.gen) connect();
        },
        document.hidden ? Math.max(wait, 10000) : wait,
      );
    };
    const refusedForNow = message => lost((message || 'The relay is busy.') + ' Trying again in about a minute.', pauseMs());
    // a socket can die without a close event (sleep, a changed network), so silence ends it. An answer waits behind a large
    // result that is still going out, so progress there counts as well
    const beat = () => {
      if (R.ws !== ws) return;
      if (ws.bufferedAmount < unsent) quiet = 0;
      unsent = ws.bufferedAmount;
      if (quiet >= MAX_QUIET) return lost('The relay stopped answering. Connecting again.');
      quiet++;
      send({ type: 'ping' });
    };
    ws.onopen = () =>
      send({
        type: 'hello',
        ...(cfg.token ? { token: cfg.token } : { session: cfg.session }),
        tabId,
        title: document.title,
        url: location.origin + location.pathname,
        tools: desc,
      });
    ws.onmessage = ev => {
      quiet = 0;
      let m;
      try {
        m = JSON.parse(ev.data);
      } catch (e) {
        return;
      }
      if (!m || typeof m.type !== 'string' || R.ws !== ws) return;
      if (m.type === 'hello/accepted') {
        R.tries = 0;
        R.code = typeof m.code === 'string' ? m.code : '';
        setState('connected');
        clearInterval(R.ping);
        R.ping = setInterval(beat, PING_MS);
        return;
      }
      if (m.type === 'hello/rejected') {
        // only a refused token is final, and a refusal that gives no reason is taken for one
        if (m.reason && m.reason !== 'token') return refusedForNow(String(m.message || '').slice(0, 200));
        stop = true;
        setState('error', m.message || 'The relay refused the token.');
        return;
      }
      if (m.type === 'replaced') {
        stop = true;
        R.replaced = true;
        setState('off', 'Another tab connected to the relay and took over.');
        return;
      }
      if (m.type === 'code' && typeof m.code === 'string') {
        R.code = m.code;
        setState(R.state, R.message);
        return;
      }
      if (m.type === 'authorized') {
        setState(R.state, R.message, String(m.client || 'An agent').slice(0, 60) + ' can now use this editor.');
        return;
      }
      if (m.type === 'cancel' && typeof m.callId === 'string') {
        if (inflight.has(m.callId)) cancelled.add(m.callId);
        return;
      }
      if (m.type === 'invoke' && typeof m.callId === 'string') {
        const t = tools.find(x => x.name === m.toolName),
          id = m.callId;
        inflight.add(id);
        (t
          ? Promise.resolve(t.execute(m.args && typeof m.args === 'object' ? m.args : {}, { cancelled: () => stop || R.ws !== ws || cancelled.has(id) }))
          : Promise.resolve(fail(new Error('no tool named ' + m.toolName)))
        )
          .catch(fail)
          .then(result => {
            inflight.delete(id);
            if (!cancelled.delete(id)) send({ type: 'result', callId: id, result });
          });
      }
    };
    ws.onclose = ev => {
      if (R.ws !== ws) return;
      // 4401 is a refused token, except when the hello was too slow to arrive
      if (stop || (ev.code === 4401 && ev.reason !== 'no hello')) {
        R.ws = null;
        clearInterval(R.ping);
        if (R.state !== 'error' && R.state !== 'off') setState('error', 'The relay refused the token.');
        return;
      }
      if (ev.code === 4429) refusedForNow();
      else lost();
    };
  }
  const mayRetry = () => R.state === 'waiting' && Date.now() >= R.notBefore;
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && mayRetry()) connect();
  });
  window.addEventListener('online', () => {
    if (mayRetry()) connect();
    else if (R.state === 'off' && autoUrl === null) start().catch(e => console.warn('[vignette-agent]', e)); // loaded offline: relay.json was out of reach
  });
  // for the Agent relay dialog: apply() after saving or clearing the settings
  agentLinks.relay = {
    status: relayStatus,
    apply: () => connect(),
    disconnect: () => disconnect('off'),
    saved: readRelay,
    // the deployment's relay: on or off in this browser, and a new private session (agents signed in before lose it)
    setAuto: on => {
      try {
        if (on) localStorage.removeItem(OFF_KEY);
        else localStorage.setItem(OFF_KEY, 'true');
        memOff = null;
      } catch (e) {
        memOff = !on;
      }
      return connect();
    },
    newSession: () => {
      sessionSecret(true);
      return connect();
    },
  };

  // registered once per page: the tool list is built once (getTools() caches it), so a later start() has nothing new to add
  /** @type {Promise<void> | null} */
  let webmcpStart = null;
  async function start() {
    await findAuto();
    const relay = target();
    if (!LOCAL && !NATIVE && !relay) return; // nothing to offer the tools to
    const tools = await getTools();
    agentLinks.tools = tools.map(t => t.name);
    if (LOCAL || NATIVE) await (webmcpStart = webmcpStart || startWebMCP(tools).catch(e => console.warn('[vignette-agent]', e))); // once: start() runs again on 'online'
    if (relay) connect();
  }
  const go = () => start().catch(e => console.warn('[vignette-agent]', e));
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go);
  else go();
})();
