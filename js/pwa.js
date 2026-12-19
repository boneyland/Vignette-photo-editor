// Installable, offline-capable app: registers the service worker (sw.js) and keeps the browser's install prompt.
// `pwa`: { canInstall(), install() }; the page asks it for the install menu item.
/** @type {{ prompt: BeforeInstallPromptEvent | null }} */
const state = { prompt: null };
export const pwa = {
  canInstall: () => !!state.prompt,
  install: async () => {
    const p = state.prompt;
    if (!p) return false;
    state.prompt = null;
    p.prompt();
    try {
      return (await p.userChoice).outcome === 'accepted';
    } catch (e) {
      return false;
    }
  },
};
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  state.prompt = e;
});
window.addEventListener('appinstalled', () => {
  state.prompt = null;
});
function register() {
  if (!('serviceWorker' in navigator)) return;
  // automated browsers (the tests) run without it, as the worker would sit between them and their request routing; ?sw=1 turns it on
  const q = new URLSearchParams(location.search).get('sw');
  if (q === '0' || (navigator.webdriver && q !== '1')) return;
  const go = () => navigator.serviceWorker.register(new URL('sw.js', document.baseURI), { scope: new URL('./', document.baseURI).pathname }).catch(() => {});
  if (document.readyState === 'complete') go();
  else window.addEventListener('load', go);
}
register();
