// More > Claude API key: Claude's features with a key the person brings, where the page does not run inside Claude. The
// key is kept only in memory (core/api-sample.js holds it in a closure): a reload or a closed tab forgets it. The field
// is a login form so a password manager can save the key and fill it in next time.
import { $, el } from '../core/util.js';
import { S } from '../core/state.js';
import { apiSample, checkKey } from '../core/api-sample.js';
import { openDialog, closeDialog } from './actions.js';
import { syncClaudeUI } from './assist.js';
import { showAsk } from './claude.js';
import { toast } from './toast.js';

/** true while Claude runs on a key from this dialog (not on the host's own Claude) */
export const keyInUse = () => !!(S.sample && /** @type {any} */ (S.sample).viaKey);
// the menu offers the dialog unless the host already provides Claude
export const keyOffered = () => !S.sample || keyInUse();

export function useKey(key) {
  S.sample = apiSample(key, {
    onRejected: () => {
      if (!keyInUse()) return;
      forgetKey();
      toast('The Claude API refused that key, so it was forgotten. Enter another under More > Claude API key.', 5200);
    },
  });
  showAsk(true);
  syncClaudeUI();
}
export function forgetKey() {
  if (!keyInUse()) return;
  S.sample = null;
  showAsk(false);
  syncClaudeUI();
}

const WHY = {
  key_rejected: 'The Claude API did not accept that key. Check it was copied whole.',
  key_forbidden: 'That key is not allowed to use the Claude API.',
  offline: 'Could not reach the Claude API. Check the connection and try again.',
  upstream_error: 'The Claude API did not answer as expected. Try again in a moment.',
};

export function openApiKey() {
  const b = el('div');
  b.appendChild(
    el(
      'p',
      null,
      'Use Claude in this editor with your own Anthropic API key. The key is kept in this tab’s memory only: it is not saved by the page, and it is sent only to Anthropic’s API. Reloading or closing the tab forgets it, so let your password manager save it and fill it in next time.',
    ),
  );
  b.appendChild(
    el(
      'p',
      'note',
      'Costs are billed to the key’s Claude Console organization. A key made only for this editor, in a workspace with a spend limit, keeps the cost of a leaked key small. Requests use Claude Opus 5.5, and Claude Haiku 5.5 for quick tasks.',
    ),
  );
  const f = /** @type {HTMLFormElement} */ (el('form'));
  f.id = 'apikey-form';
  f.method = 'post';
  f.action = '#';
  // a fixed user name, so a password manager files the key as a login for this site
  const user = /** @type {HTMLInputElement} */ (el('input'));
  user.type = 'text';
  user.name = 'username';
  user.setAttribute('autocomplete', 'username');
  user.value = 'Anthropic API key';
  user.readOnly = true;
  user.hidden = true;
  const fk = el('div', 'field'),
    lab = el('label', null, 'API key'),
    k = /** @type {HTMLInputElement} */ (el('input', 'tin'));
  k.type = 'password';
  k.id = 'apikey-input';
  k.name = 'password';
  k.setAttribute('autocomplete', 'current-password');
  k.placeholder = 'sk-ant-…';
  k.spellcheck = false;
  k.required = true;
  lab.setAttribute('for', k.id);
  fk.append(lab, k);
  const row = el('div', 'field'),
    go = el('button', 'btn ln', keyInUse() ? 'Use this key instead' : 'Use key'),
    forget = el('button', 'btn ln', 'Forget key');
  go.type = 'submit';
  go.id = 'apikey-use';
  forget.type = 'button';
  forget.id = 'apikey-forget';
  forget.hidden = !keyInUse();
  row.append(go, forget);
  const st = el('p', 'note');
  st.id = 'apikey-status';
  st.setAttribute('aria-live', 'polite');
  st.textContent = keyInUse() ? 'A key is in use in this tab.' : 'No key in use.';
  f.append(user, fk, row);
  b.append(f, st);
  k.addEventListener('keydown', e => e.stopPropagation());
  let busy = false;
  f.addEventListener('submit', async e => {
    e.preventDefault();
    const key = k.value.trim();
    if (!key || busy) return;
    busy = true;
    go.disabled = true;
    st.textContent = 'Checking the key…';
    const r = await checkKey(key);
    busy = false;
    go.disabled = false;
    if (!d.isConnected) return;
    if (!r.ok) {
      st.textContent = WHY[r.code] || WHY.upstream_error;
      k.focus();
      return;
    }
    useKey(key);
    k.value = '';
    closeDialog();
    toast('Claude is on in this tab. Press / to ask.', 3200);
  });
  forget.onclick = () => {
    forgetKey();
    forget.hidden = true;
    go.textContent = 'Use key';
    st.textContent = 'Key forgotten. Claude is off in this tab.';
  };
  const d = openDialog('Claude API key', b);
  setTimeout(() => {
    const i = $('#apikey-input');
    if (i && d.isConnected) i.focus();
  }, 30);
}
