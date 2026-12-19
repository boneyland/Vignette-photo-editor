// More > AI provider and key: the AI features with a provider the person brings, where the page does not run inside
// Claude. Anthropic goes through core/api-sample.js; OpenAI, OpenRouter, Google Gemini (its OpenAI-compatible endpoint),
// Ollama and any other OpenAI-compatible API through core/openai-sample.js. The key is kept only in memory (in the
// sample's closure): a reload or a closed tab forgets it. The provider, its address and the model are not secret and are remembered. The fields are a login form,
// so a password manager can save the key and fill it in next time.
import { $, el } from '../core/util.js';
import { S, store } from '../core/state.js';
import { ai } from '../core/ai.js';
import { apiSample, checkKey } from '../core/api-sample.js';
import { openaiSample, listModels, normalizeBase } from '../core/openai-sample.js';
import { openDialog, closeDialog } from './actions.js';
import { syncClaudeUI } from './assist.js';
import { showAsk } from './claude.js';
import { toast } from './toast.js';

/** @typedef {{ label: string, name: string, base?: string, key: 'yes' | 'no' | 'optional', editBase?: boolean, hint: string }} Provider */
/** @type {Record<string, Provider>} */
export const PROVIDERS = {
  anthropic: {
    label: 'Anthropic (Claude)',
    name: 'Claude',
    key: 'yes',
    hint: 'Requests use Claude Opus 5.5, and Claude Haiku 5.5 for quick tasks. Costs are billed to the key’s Claude Console organization.',
  },
  openai: {
    label: 'OpenAI',
    name: 'OpenAI',
    base: 'https://api.openai.com/v1',
    key: 'yes',
    hint: 'Pick a model that reads images and calls tools. Costs are billed to the key’s OpenAI organization.',
  },
  openrouter: {
    label: 'OpenRouter',
    name: 'OpenRouter',
    base: 'https://openrouter.ai/api/v1',
    key: 'yes',
    hint: 'One key for many companies’ models. Pick one that reads images and calls tools. Costs are billed to your OpenRouter credits.',
  },
  gemini: {
    label: 'Google Gemini',
    name: 'Gemini',
    base: 'https://generativelanguage.googleapis.com/v1beta/openai',
    key: 'yes',
    hint: 'Takes a Gemini API key from Google AI Studio (aistudio.google.com/apikey). Costs are billed to the key’s Google Cloud project; on the free tier Google may use what is sent to improve its products.',
  },
  ollama: {
    label: 'Ollama on this computer',
    name: 'Ollama',
    base: 'http://localhost:11434/v1',
    key: 'no',
    editBase: true,
    hint: 'Runs a model on your own computer: no key, and the photo never leaves it. Ollama must let this page in: start it with OLLAMA_ORIGINS set to this page’s address. Small models may call tools badly.',
  },
  other: {
    label: 'Other (OpenAI-compatible)',
    name: 'AI',
    base: '',
    key: 'optional',
    editBase: true,
    hint: 'Any API that speaks the OpenAI Chat Completions format and lets web pages call it, such as LM Studio. Give its address up to /v1.',
  },
};

/** true while the AI runs on a provider from this dialog (not on the host's own Claude) */
export const keyInUse = () => !!(S.sample && /** @type {any} */ (S.sample).viaKey);
// the menu offers the dialog unless the host already provides Claude
export const keyOffered = () => !S.sample || keyInUse();

const onRejected = () => {
  if (!keyInUse()) return;
  forgetKey();
  toast('The API refused the key, so it was forgotten. Enter another under More > AI provider and key.', 5200);
};
function turnOn(sample, name) {
  S.sample = sample;
  ai.name = name;
  showAsk(true);
  syncClaudeUI();
}
/** Anthropic, with this key */
export function useKey(key) {
  turnOn(apiSample(key, { onRejected }), 'Claude');
}
/**
 * an OpenAI-compatible provider: its id in PROVIDERS, the address, the key (if any), the model and the model for quick tasks
 * @param {string} id @param {string} base @param {string} key @param {string} model @param {string} [quickModel] empty: the model
 */
export function useProvider(id, base, key, model, quickModel) {
  const p = PROVIDERS[id] || PROVIDERS.other;
  turnOn(openaiSample({ base, key, model, quickModel: quickModel || undefined, onRejected }), p.name);
}
export function forgetKey() {
  if (!keyInUse()) return;
  S.sample = null;
  ai.name = 'Claude';
  showAsk(false);
  syncClaudeUI();
}

// a CORS refusal looks like any network failure to the page, so name the likely causes
const tipFor = (id, code) =>
  code !== 'offline' && code !== 'timeout'
    ? ''
    : id === 'ollama'
      ? ' Is Ollama running, with OLLAMA_ORIGINS set to ' + location.origin + '?'
      : id === 'other'
        ? ' If the address is right, the API may not let web pages call it: its settings must allow ' +
          location.origin +
          ' (CORS). From an https page, an http address other than this computer is blocked too.'
        : '';
const CHECK_S = 15; // how long the check may take before the dialog gives up
const WHY = {
  key_rejected: 'The provider did not accept that key. Check it was copied whole.',
  key_forbidden: 'That key is not allowed to use this API.',
  offline: 'Could not reach the provider. Check the address and the connection.',
  timeout: 'The provider did not answer within ' + CHECK_S + ' seconds. Check the address and the connection.',
  upstream_error: 'The provider did not answer as expected. Check the address, or try again in a moment.',
};

/** @typedef {{ base?: string, model?: string, quick?: string }} ProviderSettings */
// what each provider was last used with (its address, model and quick model), and which provider was last used; the
// key never. Earlier versions kept one provider only, as aiProvider: { id, base, model, quick }.
/** @returns {{ id: string | undefined, each: Record<string, ProviderSettings> }} */
function loadSettings() {
  /** @type {{ id?: string, base?: string, model?: string, quick?: string }} */
  const last = store.get('aiProvider', {}) || {};
  /** @type {Record<string, ProviderSettings>} */
  const each = store.get('aiProviders', {}) || {};
  if (last.id && !each[last.id] && (last.base || last.model)) each[last.id] = { base: last.base, model: last.model, quick: last.quick };
  return { id: last.id, each };
}

// a model field: a drop-down of the provider's models once it has listed them, with "Other model…" for a name to type;
// a plain text field before that, or when the list is empty. With blankLabel, the drop-down starts with an empty entry.
/**
 * @param {HTMLInputElement} input the text field, used for a name to type and as the value read on Use
 * @param {string} [blankLabel]
 * @returns {{ pick: HTMLSelectElement, reset: () => void, fill: (ids: string[]) => void }}
 */
function modelPicker(input, blankLabel) {
  const OTHER = '\u0000other';
  const pick = /** @type {HTMLSelectElement} */ (el('select', 'tin'));
  pick.id = input.id + '-pick';
  pick.hidden = true;
  const opt = (value, label) => {
    const o = /** @type {HTMLOptionElement} */ (el('option', null, label));
    o.value = value;
    pick.appendChild(o);
    return o;
  };
  const sync = () => {
    const other = pick.value === OTHER;
    input.hidden = !other;
    if (!other) input.value = pick.value;
  };
  pick.addEventListener('change', () => {
    sync();
    if (!input.hidden) input.focus();
  });
  const reset = () => {
    pick.textContent = '';
    pick.hidden = true;
    input.hidden = false;
  };
  return {
    pick,
    reset,
    /** @param {string[]} ids */
    fill(ids) {
      pick.textContent = '';
      if (!ids.length) return reset();
      const v = input.value.trim();
      if (blankLabel) opt('', blankLabel);
      else if (!v) opt('', 'Pick a model').disabled = true;
      for (const m of ids) opt(m, m);
      opt(OTHER, 'Other model…');
      pick.value = !v ? '' : ids.includes(v) ? v : OTHER;
      pick.hidden = false;
      sync();
    },
  };
}

export function openApiKey() {
  const settings = loadSettings();
  /** @type {(id: string) => ProviderSettings} */
  const saved = id => settings.each[id] || {};
  const inUse = keyInUse();
  const b = el('div');
  b.appendChild(
    el(
      'p',
      null,
      'Use the AI features in this editor with a provider of your choice. A key is kept in this tab’s memory only: it is not saved by the page, and it is sent only to that provider. Reloading or closing the tab forgets it, so let your password manager save it and fill it in next time.',
    ),
  );
  const hint = el('p', 'note');
  const f = /** @type {HTMLFormElement} */ (el('form'));
  f.id = 'apikey-form';
  f.method = 'post';
  f.action = '#';
  const field = (label, input) => {
    const w = el('div', 'field'),
      l = el('label', null, label);
    l.setAttribute('for', input.id);
    w.append(l, input);
    return w;
  };
  const sel = /** @type {HTMLSelectElement} */ (el('select', 'tin'));
  sel.id = 'ai-provider';
  sel.name = 'provider';
  for (const [id, p] of Object.entries(PROVIDERS)) {
    const o = /** @type {HTMLOptionElement} */ (el('option', null, p.label));
    o.value = id;
    sel.appendChild(o);
  }
  sel.value = settings.id && PROVIDERS[settings.id] ? settings.id : 'anthropic';
  // the user name a password manager files the key under: one entry per provider
  const user = /** @type {HTMLInputElement} */ (el('input'));
  user.type = 'text';
  user.name = 'username';
  user.setAttribute('autocomplete', 'username');
  user.readOnly = true;
  user.hidden = true;
  const base = /** @type {HTMLInputElement} */ (el('input', 'tin'));
  base.id = 'ai-base';
  base.type = 'text'; // not 'url': the browser would refuse an address without a scheme before normalizeBase() adds one
  base.inputMode = 'url';
  base.name = 'address';
  base.setAttribute('autocomplete', 'off');
  base.spellcheck = false;
  const k = /** @type {HTMLInputElement} */ (el('input', 'tin'));
  k.type = 'password';
  k.id = 'apikey-input';
  k.name = 'password';
  k.setAttribute('autocomplete', 'current-password');
  k.spellcheck = false;
  const model = /** @type {HTMLInputElement} */ (el('input', 'tin'));
  model.id = 'ai-model';
  model.name = 'model';
  model.setAttribute('autocomplete', 'off');
  model.spellcheck = false;
  model.placeholder = 'Model name';
  // quick calls (names, short judgements) can go to a smaller, cheaper model; empty uses the model above
  const quick = /** @type {HTMLInputElement} */ (el('input', 'tin'));
  quick.id = 'ai-quick-model';
  quick.name = 'quick-model';
  quick.setAttribute('autocomplete', 'off');
  quick.spellcheck = false;
  quick.placeholder = 'Optional: the model above if empty';
  const mp = modelPicker(model),
    qp = modelPicker(quick, 'Same as the model');
  const fBase = field('Address', base),
    fKey = field('API key', k),
    fModel = field('Model', model),
    fQuick = field('Model for quick tasks', quick);
  fModel.insertBefore(mp.pick, model);
  fQuick.insertBefore(qp.pick, quick);
  // the label names the drop-down while it is shown
  const labelFor = (f, p, i) => /** @type {HTMLLabelElement} */ (f.querySelector('label')).setAttribute('for', p.hidden ? i.id : p.id);
  const row = el('div', 'field'),
    go = el('button', 'btn ln', inUse ? 'Use this instead' : 'Use'),
    forget = el('button', 'btn ln', 'Forget key');
  go.type = 'submit';
  go.id = 'apikey-use';
  forget.type = 'button';
  forget.id = 'apikey-forget';
  forget.hidden = !inUse;
  row.append(go, forget);
  const st = el('p', 'note');
  st.id = 'apikey-status';
  st.setAttribute('aria-live', 'polite');
  const idle = () => (inUse ? ai.name + ' is in use in this tab.' : 'No provider in use.');
  // the status line; a problem it names (err) gives way to the idle line as soon as the key or address is changed
  const say = (t, err = false) => {
    st.textContent = t;
    st.dataset.err = err ? '1' : '';
  };
  say(idle());
  f.append(field('Provider', sel), user, fBase, fKey, fModel, fQuick, row);
  b.append(hint, f, st);
  for (const i of [base, k, model, quick]) i.addEventListener('keydown', e => e.stopPropagation());

  const relabel = () => {
    labelFor(fModel, mp.pick, model);
    labelFor(fQuick, qp.pick, quick);
  };
  /** @param {string[]} ids */
  const offer = ids => {
    mp.fill(ids);
    qp.fill(ids);
    relabel();
  };
  // the list of models, as soon as there is a key to ask with (or none is needed): the drop-downs fill in by themselves
  let listSeq = 0,
    listFor = '',
    /** @type {AbortController | null} the list request in flight */
    listCtl = null;
  // a newer list, another provider or Use: the request in flight is no longer wanted
  const stopList = () => {
    listSeq++;
    if (listCtl) listCtl.abort();
    listCtl = null;
  };
  const loadList = async () => {
    const id = sel.value,
      p = PROVIDERS[id],
      key = k.value.trim(),
      addr = (p.editBase ? normalizeBase(base.value) : p.base) || '';
    if (id === 'anthropic' || !addr || (p.key === 'yes' && !key) || busy || listFor === id + '\n' + addr + '\n' + key) return;
    listFor = id + '\n' + addr + '\n' + key;
    stopList();
    const seq = listSeq,
      ctl = (listCtl = new AbortController()),
      timer = setTimeout(() => ctl.abort(), CHECK_S * 1000);
    say('Loading the models…');
    const r = await listModels(addr, key, ctl.signal);
    clearTimeout(timer);
    if (seq !== listSeq || !d.isConnected || busy) return;
    if (!r.ok) {
      listFor = '';
      const code = ctl.signal.aborted ? 'timeout' : r.code;
      say((WHY[code] || WHY.upstream_error) + tipFor(id, code), true);
      return;
    }
    const ids = /** @type {any} */ (r).models || [];
    offer(ids);
    say(ids.length ? ids.length + ' models available.' : 'Connected. Type the model name.');
  };
  const show = () => {
    stopList();
    listFor = '';
    const p = PROVIDERS[sel.value],
      sv = saved(sel.value);
    // a password manager reads the user name through these events; set quietly, it would file the key under the first one
    user.value = p.label + ' API key';
    user.setAttribute('value', user.value);
    user.dispatchEvent(new Event('input', { bubbles: true }));
    user.dispatchEvent(new Event('change', { bubbles: true }));
    hint.textContent = p.hint;
    fBase.hidden = !p.editBase;
    if (p.editBase) base.value = sv.base || p.base || '';
    base.placeholder = p.base || 'https://…/v1';
    fKey.hidden = p.key === 'no';
    k.required = p.key === 'yes';
    k.placeholder =
      sel.value === 'anthropic' ? 'sk-ant-…' : sel.value === 'gemini' ? 'AIza…' : p.key === 'optional' ? 'Leave empty if it needs none' : 'API key';
    fModel.hidden = fQuick.hidden = sel.value === 'anthropic';
    model.value = sv.model || '';
    quick.value = sv.quick || '';
    mp.reset();
    qp.reset();
    relabel();
    say(idle());
    if (p.key === 'no') loadList();
  };
  let busy = false;
  // a key belongs to one provider: another one starts empty, for the password manager to fill with that one's
  sel.addEventListener('change', () => {
    k.value = '';
    show();
  });
  // when the field is left ('blur'; Firefox may not send 'change' for a value set by a script) or a password manager
  // fills it ('change'), not on every key typed
  for (const i of [k, base]) {
    for (const ev of ['change', 'blur']) i.addEventListener(ev, loadList);
    i.addEventListener('input', () => {
      if (st.dataset.err) say(idle());
    });
  }
  show();

  f.addEventListener('submit', async e => {
    e.preventDefault();
    if (busy) return;
    const id = sel.value,
      p = PROVIDERS[id],
      key = k.value.trim(),
      addr = (p.editBase ? normalizeBase(base.value) : p.base) || '';
    if (p.key === 'yes' && !key) return k.focus();
    if (id !== 'anthropic' && !addr) {
      say(base.value.trim() ? 'That address is not a web address (http:// or https://).' : 'Give the provider’s address.', true);
      return base.focus();
    }
    if (p.editBase) base.value = addr;
    busy = true;
    stopList();
    go.disabled = true;
    say('Checking…');
    // an address that swallows connections would otherwise leave the dialog checking for minutes
    const ctl = new AbortController(),
      timer = setTimeout(() => ctl.abort(), CHECK_S * 1000);
    const r0 = id === 'anthropic' ? await checkKey(key, ctl.signal) : await listModels(addr, key, ctl.signal);
    clearTimeout(timer);
    const r = !r0.ok && ctl.signal.aborted ? { ok: false, code: 'timeout' } : r0;
    busy = false;
    go.disabled = false;
    if (!d.isConnected) return;
    if (!r.ok) {
      say((WHY[r.code] || WHY.upstream_error) + tipFor(id, r.code), true);
      (p.key === 'no' ? base : k).focus();
      return;
    }
    if (id !== 'anthropic') {
      const ids = /** @type {any} */ (r).models || [];
      if (mp.pick.hidden) offer(ids);
      if (!model.value.trim()) {
        say(ids.length ? 'Connected. Pick a model (' + ids.length + ' available), then press Use.' : 'Connected. Type the model name, then press Use.');
        return (mp.pick.hidden ? model : mp.pick).focus();
      }
    }
    const m = model.value.trim(),
      qm = quick.value.trim();
    const other = id !== 'anthropic';
    settings.each[id] = { base: p.editBase ? addr : undefined, model: other ? m : undefined, quick: other && qm ? qm : undefined };
    store.set('aiProviders', settings.each);
    store.set('aiProvider', { id });
    if (!other) useKey(key);
    else useProvider(id, addr, key, m, qm);
    k.value = '';
    closeDialog();
    toast(ai.name + ' is on in this tab. Press / to ask.', 3200);
  });
  forget.onclick = () => {
    forgetKey();
    forget.hidden = true;
    go.textContent = 'Use';
    say('Key forgotten. The AI features are off in this tab.');
  };
  const d = openDialog('AI provider and key', b);
  setTimeout(() => {
    const i = $(PROVIDERS[sel.value].key === 'no' ? '#ai-model' : '#apikey-input');
    if (i && d.isConnected) i.focus();
  }, 30);
}
