// The editor puts nothing on window (step 4.12). The tests read its internals through window.__app (js/ui/test-hooks.js),
// window.__vignetteAgent (the agent hooks) and the three agent-script links, so this adds them to each page from the
// test's side: once the page's own modules have run, it imports the same module instances and exposes them.
// usage: await exposeHooks(page)   (before the first goto; reloads and later pages of that page are covered)
export async function exposeHooks(page) {
  await page.addInitScript(() => {
    if (!/^https?:/.test(location.href)) return;
    const base = n => new URL(n, document.baseURI).href;
    let links = null;
    const link = k => ({ configurable: true, get: () => (links && links[k]) || undefined });
    Object.defineProperty(window, '__vignetteRelay', link('relay'));
    Object.defineProperty(window, '__vignetteAgentTools', link('tools'));
    Object.defineProperty(window, '__vignetteWebMCPInfo', link('info'));
    const go = () => Promise.all([import(base('js/ui/test-hooks.js')), import(base('js/core/agent-links.js'))]).then(([t, l]) => {
      links = l.agentLinks; window.__app = t.app; window.__vignetteAgent = t.agentHooks;
    }, () => {});
    window.__hooksReady = new Promise(res => {
      const run = () => go().then(res);
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run, { once: true }); else run();
    });
  });
  // goto and reload resolve once the hooks are in place, so a test can use them straight after
  for (const m of ['goto', 'reload']) {
    const orig = page[m].bind(page);
    page[m] = async (...a) => { const r = await orig(...a); await page.evaluate(() => window.__hooksReady).catch(() => {}); return r; };
  }
}
