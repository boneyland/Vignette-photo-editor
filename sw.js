// Service worker: makes Vignette installable and lets it run offline after the first visit.
//
// Update strategy: network first. Every same-origin file is fetched from the network when it can be (the host sends
// Cache-Control: no-cache, so that is a cheap revalidation) and the copy in the cache is refreshed; the cache is used
// only when the network fails or does not answer within NET_WAIT. So a deploy is live on the next load, nothing
// goes stale while online, and no version number has to be bumped. Everything in PRECACHE is stored at install so
// the first offline visit already finds the whole editor, RAW/HEIC/TIFF decoders, WASM, fonts and samples.
//
// Never touched here: other origins (the agent relay's /mcp, /page and OAuth pages live on another host, and its
// WebSocket is not a fetch), and on this origin the server's own API (api/, photos/) and relay.json, which must
// reflect the live state. Offline those simply fail, and the page handles that (see the relay code in agent/).
const CACHE = 'vignette-app';
const PRECACHE = [
  './',
  'index.html',
  'manifest.webmanifest',
  'thumb.png',
  'css/vignette.css',
  'js/main.js',
  'js/wiring.js',
  'js/core/hooks.js',
  'js/core/steps.js',
  'js/core/tool-args.js',
  'js/core/frame-layout.js',
  'js/ui/toast.js',
  'js/ui/intro.js',
  'js/ui/view.js',
  'js/ui/svg-size.js',
  'js/ui/heal.js',
  'js/ui/api-key.js',
  'js/core/util.js',
  'js/core/constants.js',
  'js/gpu/shaders.js',
  'js/core/demo.js',
  'js/core/state.js',
  'js/core/agent-links.js',
  'js/core/api-sample.js',
  'js/core/openai-sample.js',
  'js/core/ai.js',
  'js/core/model.js',
  'js/core/analysis.js',
  'js/gpu/area.js',
  'js/core/outline.js',
  'js/app/selection.js',
  'js/ui/selection.js',
  'js/ui/status.js',
  'js/gpu/engine.js',
  'js/app/gl.js',
  'js/app/cleanup.js',
  'js/app/render.js',
  'js/app/hist-store.js',
  'js/app/history.js',
  'js/app/layer-blobs.js',
  'js/app/layer-stack.js',
  'js/app/layer-thumbs.js',
  'js/app/lift.js',
  'js/app/library.js',
  'js/app/mask-px.js',
  'js/app/folders.js',
  'js/app/stacking.js',
  'js/app/raw.js',
  'js/app/formats.js',
  'js/app/export.js',
  'js/app/export-data.js',
  'js/app/png16.js',
  'js/app/zip.js',
  'js/app/photos.js',
  'js/app/restore.js',
  'js/app/fallback2d.js',
  'js/ui/components.js',
  'js/ui/frames.js',
  'js/ui/masks.js',
  'js/ui/layer-list.js',
  'js/ui/layers-panel.js',
  'js/ui/interactions.js',
  'js/ui/claude.js',
  'js/ui/vibe.js',
  'js/ui/templates.js',
  'js/ui/simple.js',
  'js/ui/actions.js',
  'js/ui/menu.js',
  'js/ui/onboarding.js',
  'js/ui/palette.js',
  'js/ui/photo-menu.js',
  'js/ui/library.js',
  'js/ui/library-bar.js',
  'js/ui/cull.js',
  'js/ui/batch.js',
  'js/ui/refine.js',
  'js/ui/tools.js',
  'js/ui/agent-hooks.js',
  'js/ui/panels.js',
  'js/ui/layout.js',
  'js/ui/keyboard.js',
  'js/ui/assist.js',
  'js/ui/set.js',
  'js/ui/folders.js',
  'js/core/region.js',
  'js/core/curve-edit.js',
  'js/core/look-transfer.js',
  'js/app/layer-tex.js',
  'js/layers.js',
  'js/srgb-icc.js',
  'js/zlib-stored.js',
  'js/stack.js',
  'js/stack-worker.js',
  'js/superres.js',
  'js/formats.js',
  'js/formats-worker.js',
  'js/pwa.js',
  'agent/vignette-webmcp.js',
  'lib/fonts/fonts.css',
  'lib/fonts/Archivo-normal-800-latin-ext.woff2',
  'lib/fonts/Archivo-normal-800-latin.woff2',
  'lib/fonts/Caveat-normal-500-latin-ext.woff2',
  'lib/fonts/Caveat-normal-500-latin.woff2',
  'lib/fonts/CourierPrime-normal-400-latin-ext.woff2',
  'lib/fonts/CourierPrime-normal-400-latin.woff2',
  'lib/fonts/Inter-normal-400-latin-ext.woff2',
  'lib/fonts/Inter-normal-400-latin.woff2',
  'lib/fonts/PlayfairDisplay-italic-400-latin-ext.woff2',
  'lib/fonts/PlayfairDisplay-italic-400-latin.woff2',
  'lib/fonts/PlayfairDisplay-normal-700-latin-ext.woff2',
  'lib/fonts/PlayfairDisplay-normal-700-latin.woff2',
  'lib/flashraw/browser.js',
  'lib/flashraw/core.js',
  'lib/flashraw/errors.js',
  'lib/flashraw/flashraw.wasm',
  'lib/flashraw/flashraw_bindgen.js',
  'lib/flashraw/flashraw_simd.wasm',
  'lib/flashraw/threads.js',
  'lib/flashraw/worker-entry.browser.js',
  'lib/flashraw/worker-protocol.js',
  'lib/flashraw/worker.browser.js',
  'lib/libheif/libheif.js',
  'lib/libheif/libheif.wasm',
  'lib/utif/UTIF.js',
  'lib/utif/pako_inflate.min.js',
  'lib/webmcp/global/index.iife.js',
  'lib/webmcp/relay/embed.js',
  'lib/webmcp/relay/widget.html',
  'lib/webmcp/relay/widget.js',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'icons/apple-touch-icon.png',
  'samples/beach.jpg',
  'samples/camera.jpg',
  'samples/portrait.jpg',
  'samples/skyline.jpg',
  'samples/waterfall.jpg',
];
const NET_WAIT = 4000; // ms before a slow network gives way to the cache (the request carries on and refreshes the cache)
const LIVE = /(^|\/)(api|photos|mcp|page|healthz)(\/|$)|(^|\/)relay\.json$/;

self.addEventListener('install', e => {
  e.waitUntil(
    (async () => {
      const c = await caches.open(CACHE);
      await Promise.all(
        PRECACHE.map(async u => {
          const r = await fetch(new Request(u, { cache: 'reload' }));
          if (!r.ok) throw new Error(u + ': HTTP ' + r.status);
          await c.put(u === './' ? new URL('./', self.registration.scope).href : u, r);
        }),
      );
      await self.skipWaiting();
    })(),
  );
});
self.addEventListener('activate', e => {
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k !== CACHE && k.startsWith('vignette-')) await caches.delete(k);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', e => {
  const req = e.request,
    url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || req.headers.has('range')) return;
  if (LIVE.test(url.pathname.slice(new URL(self.registration.scope).pathname.length - 1))) return;
  e.respondWith(networkFirst(e, req, req.mode === 'navigate'));
});

async function networkFirst(e, req, nav) {
  const cache = await caches.open(CACHE);
  const net = fetch(req).then(res => {
    // keep only complete, successful answers; the copy is refreshed even when the cache answered first
    if (res.status === 200 && res.type === 'basic') cache.put(req, res.clone()).catch(() => {});
    return res;
  });
  e.waitUntil(net.catch(() => {}));
  const hit = () => cache.match(req, { ignoreSearch: nav }).then(r => r || (nav ? cache.match(new URL('./', self.registration.scope).href) : undefined));
  let timer;
  const slow = new Promise(r => {
    timer = setTimeout(() => hit().then(r), NET_WAIT);
  });
  try {
    return await Promise.race(
      [net, slow].map(p =>
        p.then(v => {
          if (!v) throw 0;
          return v;
        }),
      ),
    );
  } catch (err) {
    const r = await hit();
    if (r) return r;
    return net;
  } finally {
    clearTimeout(timer);
  }
}
