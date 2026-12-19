// The editor puts nothing on window (step 4.12). The tests read its internals through window.__app (tests/in-page/test-hooks.mjs),
// window.__vignetteAgent (the agent hooks) and the three agent-script links, so this adds them to each page from the
// test's side: once the page's own modules have run, it imports the same module instances and exposes them.
// usage: await exposeHooks(page)   (before the first goto; reloads and later pages of that page are covered)
export async function exposeHooks(page) {
  await page.addInitScript(() => {
    if (!/^https?:/.test(location.href)) return;
    const base = n => new URL(n, document.baseURI).href;
    let links = null;
    // a setter too: a checkout from before step 4.12 still assigns these itself, and a getter-only property would throw there
    const link = k => ({
      configurable: true,
      get: () => (links && links[k]) || undefined,
      set(v) {
        Object.defineProperty(window, '__vignette' + { relay: 'Relay', tools: 'AgentTools', info: 'WebMCPInfo' }[k], {
          value: v,
          writable: true,
          configurable: true,
        });
      },
    });
    Object.defineProperty(window, '__vignetteRelay', link('relay'));
    Object.defineProperty(window, '__vignetteAgentTools', link('tools'));
    Object.defineProperty(window, '__vignetteWebMCPInfo', link('info'));
    const urls = [base('tests/in-page/test-hooks.mjs'), base('js/core/agent-links.js')];
    const go = () =>
      Promise.all(urls.map(u => import(u))).then(
        ([t, l]) => {
          links = l.agentLinks;
          if (t.app) window.__app = t.app; // a checkout from before step 4.12 sets its own, and exports neither
          if (t.agentHooks) window.__vignetteAgent = t.agentHooks;
        },
        async e => {
          // an older checkout lacks one of the files and has no hooks to expose; any other failure is reported by goto
          const missing = await Promise.all(
            urls.map(u =>
              fetch(u, { cache: 'no-store' }).then(
                r => r.status === 404,
                () => false,
              ),
            ),
          );
          if (!missing.includes(true)) window.__hooksError = String((e && e.stack) || e);
        },
      );
    window.__hooksReady = new Promise(res => {
      const run = () => go().then(res);
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run, { once: true });
      else run();
    });
  });
  // goto, reload, goBack and goForward resolve once the hooks are in place, so a test can use them straight after;
  // an import that never settles fails the navigation after HOOKS_TIMEOUT instead of hanging the test
  const HOOKS_TIMEOUT = 30000;
  for (const m of ['goto', 'reload', 'goBack', 'goForward']) {
    const orig = page[m].bind(page);
    page[m] = async (...a) => {
      const r = await orig(...a);
      let timer;
      const late = new Promise((_, no) => {
        timer = setTimeout(() => no(new Error(`test hooks did not load within ${HOOKS_TIMEOUT / 1000} s`)), HOOKS_TIMEOUT);
      });
      try {
        await Promise.race([page.evaluate(() => window.__hooksReady).catch(() => {}), late]);
      } finally {
        clearTimeout(timer);
      }
      const err = await page.evaluate(() => window.__hooksError).catch(() => null);
      if (err) throw new Error('test hooks failed to load: ' + err);
      return r;
    };
  }
}
