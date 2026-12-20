// Claude with your own API key: More > Claude API key checks the key, keeps it in memory only, and the Claude panel then
// works through the Messages API with tools (the stream, a tool call that moves a slider, the reply), JSON requests, a
// refused key and Forget; then the same through an OpenAI-compatible provider (address, model list, tool calls, the
// provider's name in the UI). Both APIs are faked with page.route, so no key or network is needed.
// usage: node tests/apikey-e2e.mjs [chromium|firefox]   (PORT=… picks another port; CHROME=/FIREFOX= as in agent-e2e)
import { startServer, tmpDir } from './serve-helper.mjs';
import { chromium, firefox } from 'playwright';
import { CHROME_GL } from './chrome-gl.mjs';
import { exposeHooks } from './hooks.mjs';

const PORT = +process.env.PORT || 8080,
  ORIGIN = `http://localhost:${PORT}`,
  HEADED = !!process.env.HEADED;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const which = process.argv.slice(2).filter(a => /^(chromium|firefox)$/.test(a));
const results = [];
let current = '';
const check = (name, ok, info) => {
  results.push(ok);
  console.log((ok ? 'PASS ' : 'FAIL ') + '[' + current + '] ' + name + (info ? '  ' + info : ''));
};
const launch = name =>
  name === 'chromium'
    ? chromium.launch({ headless: !HEADED, executablePath: process.env.CHROME || undefined, args: [...CHROME_GL] })
    : firefox.launch({
        headless: !HEADED,
        firefoxUserPrefs: { 'webgl.force-enabled': true },
        ...(process.env.FIREFOX ? { channel: 'moz-firefox', executablePath: process.env.FIREFOX } : {}),
      });
async function until(fn, ms = 15000) {
  const t = Date.now();
  let v;
  while (Date.now() - t < ms) {
    v = await fn();
    if (v) return v;
    await sleep(200);
  }
  return v;
}

const GOOD = 'sk-ant-test-good',
  CORS = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
  };
// a Messages API stream: text, then optionally one tool call, then the stop reason
function sse(text, tool, stop) {
  const ev = [];
  const add = (type, o) => ev.push('event: ' + type + '\ndata: ' + JSON.stringify(Object.assign({ type }, o)) + '\n\n');
  add('message_start', {
    message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], usage: { input_tokens: 10, output_tokens: 0 } },
  });
  add('content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '' } });
  add('content_block_delta', { index: 0, delta: { type: 'signature_delta', signature: 'sig' } });
  add('content_block_stop', { index: 0 });
  add('content_block_start', { index: 1, content_block: { type: 'text', text: '' } });
  for (const part of text.match(/.{1,6}/g) || []) add('content_block_delta', { index: 1, delta: { type: 'text_delta', text: part } });
  add('content_block_stop', { index: 1 });
  if (tool) {
    const js = JSON.stringify(tool.input);
    add('content_block_start', { index: 2, content_block: { type: 'tool_use', id: 'toolu_1', name: tool.name, input: {} } });
    add('content_block_delta', { index: 2, delta: { type: 'input_json_delta', partial_json: js.slice(0, 9) } });
    add('content_block_delta', { index: 2, delta: { type: 'input_json_delta', partial_json: js.slice(9) } });
    add('content_block_stop', { index: 2 });
  }
  add('message_delta', { delta: { stop_reason: stop, stop_details: null }, usage: { output_tokens: 20 } });
  add('message_stop', {});
  return ev.join('');
}

// an OpenAI-compatible Chat Completions stream: text, then optionally one tool call split over two chunks
function oaiSse(text, tool) {
  const ev = [];
  const add = o => ev.push('data: ' + JSON.stringify(o) + '\n\n');
  const ch = (delta, finish) => add({ id: 'c1', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish || null }] });
  ch({ role: 'assistant', content: '' });
  for (const part of text.match(/.{1,6}/g) || []) ch({ content: part });
  if (tool) {
    const js = JSON.stringify(tool.input);
    ch({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: tool.name, arguments: js.slice(0, 7) } }] });
    ch({ tool_calls: [{ index: 0, function: { arguments: js.slice(7) } }] });
  }
  ch({}, tool ? 'tool_calls' : 'stop');
  ev.push('data: [DONE]\n\n');
  return ev.join('');
}

async function run(name) {
  current = name;
  let srv, browser;
  try {
    srv = await startServer({ port: PORT, photos: tmpDir('vignette-key-'), exports: tmpDir('vignette-key-exports-') });
    browser = await launch(name);
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    const errs = [];
    page.on('pageerror', e => {
      // Firefox reports the requests that fail on purpose (unreachable.test, and Ollama, not running here, whose models
      // the dialog loads when it is chosen) as page errors
      if (/Cross-Origin Request Blocked.*(unreachable\.test|localhost:11434)/.test(String(e))) return;
      errs.push(String(e));
    });
    await exposeHooks(page);
    await page.addInitScript(() => {
      try {
        localStorage.setItem('lumens.inviteOff', 'true');
      } catch (e) {}
      // keep each Messages API request body, in order, for the route below
      window.__apiBodies = [];
      const f = window.fetch;
      window.fetch = function (u, o) {
        if (
          /^https:\/\/(api\.anthropic\.com\/v1\/messages|llm\.test\/v1\/chat|generativelanguage\.googleapis\.com\/v1beta\/openai\/chat)/.test(String(u)) &&
          o &&
          typeof o.body === 'string'
        )
          window.__apiBodies.push(o.body);
        return f.apply(this, arguments);
      };
    });
    const calls = [];
    let keyOk = true;
    await page.route('https://api.anthropic.com/**', async route => {
      const req = route.request(),
        url = new URL(req.url());
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
      const h = req.headers();
      if (url.pathname === '/v1/models') {
        const ok = h['x-api-key'] === GOOD && keyOk;
        return route.fulfill({
          status: ok ? 200 : 401,
          headers: { ...CORS, 'content-type': 'application/json' },
          body: JSON.stringify(ok ? { data: [] } : { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }),
        });
      }
      // Playwright's Firefox route leaves out large bodies (a photo rendition): then the copy the page kept is read instead
      const raw = req.postDataBuffer();
      const body = JSON.parse(raw ? raw.toString() : await page.evaluate(() => window.__apiBodies.shift() || '{}'));
      if (raw) await page.evaluate(() => window.__apiBodies.shift());
      calls.push({ headers: h, body });
      if (h['x-api-key'] !== GOOD || !keyOk)
        return route.fulfill({
          status: 401,
          headers: { ...CORS, 'content-type': 'application/json' },
          body: JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }),
        });
      const lastMsg = body.messages[body.messages.length - 1],
        first = lastMsg.content.find(c => c.type === 'text'),
        prompt = first ? first.text : '';
      let out;
      if (body.system) out = sse('{"steps":[],"note":"ok","versions":[]}', null, 'end_turn');
      else if (prompt.startsWith('[check]')) out = sse('Checked: it looks right.', null, 'end_turn');
      else if (lastMsg.content.some(c => c.type === 'tool_result')) out = sse('Brighter now.', null, 'end_turn');
      else if (body.tools) out = sse('Lifting the exposure. ', { name: 'set_adjustments', input: { values: { exposure: 0.4 }, why: 'Brighter' } }, 'tool_use');
      else out = sse('Hello.', null, 'end_turn');
      return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/event-stream' }, body: out });
    });
    await page.goto(ORIGIN + '/?instant=1', { waitUntil: 'load' });
    await until(() => page.evaluate(() => !!(window.__app && window.__app.S.cur)));

    check('without a key, Claude is off (the button is Fix it)', await page.evaluate(() => !window.__app.S.sample));
    await page.click('#b-more');
    check('the menu offers Claude API key', await page.isVisible('#m-apikey'));
    await page.click('#m-apikey');
    await page.waitForSelector('#apikey-input');
    check(
      'the key field is a password field a password manager can fill',
      await page.evaluate(() => {
        const k = /** @type {HTMLInputElement} */ (document.querySelector('#apikey-input')),
          u = /** @type {HTMLInputElement | null} */ (document.querySelector('#apikey-form input[autocomplete="username"]'));
        return k.type === 'password' && k.getAttribute('autocomplete') === 'current-password' && !!k.closest('form') && !!u && !!u.value;
      }),
    );
    await page.fill('#apikey-input', 'sk-ant-wrong');
    await page.click('#apikey-use');
    await until(() => page.evaluate(() => /did not accept/.test(document.querySelector('#apikey-status').textContent)), 8000);
    check(
      'a wrong key is refused and Claude stays off',
      await page.evaluate(() => /did not accept/.test(document.querySelector('#apikey-status').textContent) && !window.__app.S.sample),
    );

    await page.fill('#apikey-input', GOOD);
    await page.click('#apikey-use');
    const on = await until(() => page.evaluate(() => !!(window.__app.S.sample && window.__app.S.sample.viaKey)), 8000);
    check('a good key turns Claude on', !!on);
    check('the dialog closed', !(await page.isVisible('#apikey-input')));
    // the ask bar shows every suggestion chip whole: they wrap onto a second row rather than run off its right edge
    if (!(await page.isVisible('#ask-in'))) await page.click('#b-claude');
    const chips = await until(() =>
      page.evaluate(() => {
        const a = document.querySelector('#ask')?.getBoundingClientRect(),
          cs = [...document.querySelectorAll('#ask-sug .chip')].map(c => c.getBoundingClientRect());
        if (!a || cs.length < 4) return null;
        return { n: cs.length, cut: cs.filter(r => r.left < a.left || r.right > a.right || r.bottom > a.bottom).length };
      }),
    );
    check('the ask bar shows every suggestion chip whole', !!chips && chips.cut === 0, JSON.stringify(chips));
    check(
      'the key is not in localStorage or sessionStorage',
      await page.evaluate(k => {
        const all = s => Array.from({ length: s.length }, (_, i) => s.getItem(s.key(i)) || '').join('\n');
        return !all(localStorage).includes(k) && !all(sessionStorage).includes(k);
      }, GOOD),
    );

    // ask: a tool call moves Exposure, then the reply shows
    const exp0 = await page.evaluate(() => window.__app.P.exposure);
    await page.evaluate(() => window.__app.ask('make it brighter'));
    const asked = await until(() => page.evaluate(() => window.__app.last.ask && window.__app.last.ask.outcome !== 'running' && window.__app.last.ask), 20000);
    check('the ask finished', asked && asked.outcome === 'done', JSON.stringify(asked && { outcome: asked.outcome, code: asked.code }));
    check('it ran with tools', asked && asked.mode === 'tools');
    const exp1 = await page.evaluate(() => window.__app.P.exposure);
    check('the tool call set Exposure', Math.abs(exp1 - 0.4) < 1e-6 && exp1 !== exp0, exp0 + ' -> ' + exp1);
    check('the reply is the model’s text', asked && /Brighter now/.test(asked.reply), asked && asked.reply);
    const first = calls[0];
    check(
      'requests go with the key, the browser-access header, the API version and server-side fallback',
      !!first &&
        first.headers['x-api-key'] === GOOD &&
        first.headers['anthropic-dangerous-direct-browser-access'] === 'true' &&
        !!first.headers['anthropic-version'] &&
        /server-side-fallback-2026-07-01/.test(first.headers['anthropic-beta'] || '') &&
        first.body.fallbacks === 'default' &&
        first.body.stream === true,
    );
    check('the default model is Claude Opus 5.5', !!first && first.body.model === 'claude-opus-5-5');
    check(
      'tools are sent with their schemas',
      !!first &&
        Array.isArray(first.body.tools) &&
        first.body.tools.some(t => t.name === 'set_adjustments' && t.input_schema && t.input_schema.type === 'object'),
    );
    const second = calls.find(c => c.body.messages.length === 3);
    check(
      'the tool result goes back with the assistant turn, its thinking block kept',
      !!second &&
        second.body.messages[1].role === 'assistant' &&
        second.body.messages[1].content.some(b => b.type === 'thinking' && b.signature === 'sig') &&
        second.body.messages[1].content.some(b => b.type === 'tool_use' && b.id === 'toolu_1') &&
        second.body.messages[2].content.some(b => b.type === 'tool_result' && b.tool_use_id === 'toolu_1'),
    );
    check(
      'a photo rendition was sent as an image',
      !!first && first.body.messages[0].content.some(b => b.type === 'image' && b.source && b.source.type === 'base64'),
    );

    // a JSON request (as the batch plan and the versions use) parses the reply
    const j = await page.evaluate(() => window.__app.S.sample.json('give json', {}));
    check('json() returns the parsed reply', j && j.note === 'ok', JSON.stringify(j));
    const q = await page.evaluate(async () => {
      await window.__app.S.sample.json('quick', { modelTier: 'quick' });
    });
    void q;
    check('the quick tier uses Claude Haiku 5.5', calls[calls.length - 1].body.model === 'claude-haiku-5-5');

    // the key stops working: Claude turns off and says why
    keyOk = false;
    await page.evaluate(() => window.__app.ask('again'));
    await until(() => page.evaluate(() => !window.__app.S.sample), 10000);
    check('a refused key is forgotten and Claude turns off', await page.evaluate(() => !window.__app.S.sample));
    keyOk = true;

    // Forget
    await page.click('#b-more');
    await page.click('#m-apikey');
    await page.fill('#apikey-input', GOOD);
    await page.click('#apikey-use');
    await until(() => page.evaluate(() => !!window.__app.S.sample), 8000);
    await page.click('#b-more');
    await page.click('#m-apikey');
    check('Forget key is offered while a key is in use', await page.isVisible('#apikey-forget'));
    await page.click('#apikey-forget');
    check('Forget key turns Claude off', await page.evaluate(() => !window.__app.S.sample));
    check('the dialog stays open and says so', /forgotten/.test(await page.textContent('#apikey-status')));
    await page.keyboard.press('Escape');

    // a reload forgets the key
    await page.click('#b-more');
    await page.click('#m-apikey');
    await page.fill('#apikey-input', GOOD);
    await page.click('#apikey-use');
    await until(() => page.evaluate(() => !!window.__app.S.sample), 8000);
    await page.reload({ waitUntil: 'load' });
    await until(() => page.evaluate(() => !!(window.__app && window.__app.S.cur)));
    check('a reload forgets the key', await page.evaluate(() => !window.__app.S.sample));

    // ---- an OpenAI-compatible provider (Other), with a model picked from its list ----
    const oai = [];
    await page.route('https://llm.test/**', async route => {
      const req = route.request(),
        url = new URL(req.url());
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
      const auth = req.headers().authorization || '';
      if (url.pathname === '/v1/models')
        return route.fulfill({
          status: auth === 'Bearer ' + GOOD ? 200 : 401,
          headers: { ...CORS, 'content-type': 'application/json' },
          body: JSON.stringify(
            auth === 'Bearer ' + GOOD ? { object: 'list', data: [{ id: 'vision-tools-1' }, { id: 'tiny-text' }] } : { error: { message: 'bad key' } },
          ),
        });
      const raw = req.postDataBuffer();
      const body = JSON.parse(raw ? raw.toString() : await page.evaluate(() => window.__apiBodies.shift() || '{}'));
      if (raw) await page.evaluate(() => window.__apiBodies.shift());
      oai.push({ auth, body });
      const last = body.messages[body.messages.length - 1];
      const firstText = typeof last.content === 'string' ? last.content : ((last.content || []).find(c => c.type === 'text') || {}).text || '';
      let out;
      if (body.messages[0].role === 'system') out = oaiSse('```json\n{"note":"ok"}\n```');
      else if (firstText.startsWith('[check]')) out = oaiSse('Checked.');
      else if (last.role === 'tool') out = oaiSse('Warmer now.');
      else if (body.tools) out = oaiSse('Warming it. ', { name: 'set_adjustments', input: { values: { temp: 25 }, why: 'Warmer' } });
      else out = oaiSse('Hello.');
      return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/event-stream' }, body: out });
    });
    await page.click('#b-more');
    check('the menu item is named for any provider', (await page.textContent('#m-apikey')).includes('AI provider and key'));
    await page.click('#m-apikey');
    await page.selectOption('#ai-provider', 'other');
    check('Other shows the address and model fields', (await page.isVisible('#ai-base')) && (await page.isVisible('#ai-model')));
    check(
      'the password manager files the key under the provider',
      (await page.evaluate(() => document.querySelector('#apikey-form input[autocomplete="username"]').value)) === 'Other (OpenAI-compatible) API key',
    );
    await page.fill('#ai-base', 'llm.test/v1/'); // no scheme: https:// is added
    await page.fill('#apikey-input', GOOD);
    await page.click('#apikey-use');
    await until(() => page.evaluate(() => /Pick a model/.test(document.querySelector('#apikey-status').textContent)), 8000);
    check(
      'with no model given, the models it lists are offered',
      await page.evaluate(
        () =>
          Array.from(document.querySelectorAll('#ai-model-pick option'))
            .filter(o => o.value && !o.value.startsWith('\u0000'))
            .map(o => o.value)
            .join(',') === 'tiny-text,vision-tools-1',
      ),
    );
    check('nothing is turned on before a model is picked', await page.evaluate(() => !window.__app.S.sample));
    check('the model field became a drop-down', (await page.isVisible('#ai-model-pick')) && !(await page.isVisible('#ai-model')));
    await page.selectOption('#ai-model-pick', 'vision-tools-1');
    await page.click('#apikey-use');
    await until(() => page.evaluate(() => !!(window.__app.S.sample && window.__app.S.sample.viaKey)), 8000);
    check('the provider turns the AI features on', await page.evaluate(() => !!window.__app.S.sample));
    check('the AI button carries the provider’s name', (await page.textContent('#b-claude span')).trim() === 'AI');
    const t0 = await page.evaluate(() => window.__app.P.temp);
    await page.evaluate(() => window.__app.ask('make it warmer'));
    const a2 = await until(
      () =>
        page.evaluate(
          () =>
            window.__app.last.ask && window.__app.last.ask.text === 'make it warmer' && window.__app.last.ask.outcome !== 'running' && window.__app.last.ask,
        ),
      20000,
    );
    check('the ask finished with tools', a2 && a2.outcome === 'done' && a2.mode === 'tools', JSON.stringify(a2 && { outcome: a2.outcome, code: a2.code }));
    const t1 = await page.evaluate(() => window.__app.P.temp);
    check('the tool call set Temp', t1 === 25 && t1 !== t0, t0 + ' -> ' + t1);
    check('the reply is the model’s text', a2 && /Warmer now/.test(a2.reply), a2 && a2.reply);
    const o1 = oai[0];
    check(
      'requests go to the address with the bearer key, the model, tools and the photo',
      !!o1 &&
        o1.auth === 'Bearer ' + GOOD &&
        o1.body.model === 'vision-tools-1' &&
        o1.body.stream === true &&
        o1.body.tools.some(t => t.type === 'function' && t.function.name === 'set_adjustments' && t.function.parameters.type === 'object') &&
        o1.body.messages[0].content.some(c => c.type === 'image_url' && /^data:image\/jpeg;base64,/.test(c.image_url.url)),
    );
    const o2 = oai.find(c => c.body.messages.some(m => m.role === 'tool'));
    check(
      'the tool result goes back after the assistant’s tool call',
      !!o2 &&
        o2.body.messages.some(
          m => m.role === 'assistant' && m.tool_calls && m.tool_calls[0].id === 'call_1' && JSON.parse(m.tool_calls[0].function.arguments).values.temp === 25,
        ) &&
        o2.body.messages.some(m => m.role === 'tool' && m.tool_call_id === 'call_1'),
    );
    const j2 = await page.evaluate(() => window.__app.S.sample.json('give json', {}));
    check('json() reads JSON inside a code fence', j2 && j2.note === 'ok', JSON.stringify(j2));
    await page.reload({ waitUntil: 'load' });
    await until(() => page.evaluate(() => !!(window.__app && window.__app.S.cur)));
    check('a reload forgets the key and puts the name back', await page.evaluate(() => !window.__app.S.sample));
    await page.click('#b-more');
    await page.click('#m-apikey');
    check(
      'the provider, address and model are remembered, the key is not',
      (await page.inputValue('#ai-provider')) === 'other' &&
        (await page.inputValue('#ai-base')) === 'https://llm.test/v1' &&
        (await page.inputValue('#ai-model')) === 'vision-tools-1' &&
        (await page.inputValue('#apikey-input')) === '' &&
        (await page.evaluate(k => !JSON.stringify(localStorage).includes(k), GOOD)),
    );
    const norm = await page.evaluate(async () => {
      const { normalizeBase } = await import('/js/core/openai-sample.js');
      return [
        'localhost:11434/v1',
        '192.168.1.5:1234/v1/',
        '[::1]:8080/v1',
        'api.example.com/v1',
        'http://localhost:11434/v1/',
        'ftp://x.test',
        'javascript:alert(1)',
        '',
      ].map(normalizeBase);
    });
    check(
      'addresses without a scheme get http:// on this computer and private networks, https:// otherwise; others are refused',
      JSON.stringify(norm) ===
        JSON.stringify([
          'http://localhost:11434/v1',
          'http://192.168.1.5:1234/v1',
          'http://[::1]:8080/v1',
          'https://api.example.com/v1',
          'http://localhost:11434/v1',
          null,
          null,
          null,
        ]),
      JSON.stringify(norm),
    );
    await page.selectOption('#ai-provider', 'other');
    await page.route('https://unreachable.test/**', route => route.abort('failed')); // as a CORS refusal looks to the page
    await page.fill('#ai-base', 'https://unreachable.test/v1');
    await page.click('#apikey-use');
    const tip = await until(
      () =>
        page.evaluate(() => (/CORS/.test(document.querySelector('#apikey-status').textContent) ? document.querySelector('#apikey-status').textContent : '')),
      15000,
    );
    check('an unreachable custom address explains CORS and names this page’s address', !!tip && tip.includes(new URL(ORIGIN).origin), tip);
    // an address that never answers: the check gives up after 15 s instead of hanging
    await page.route('https://silent.test/**', () => {}); // never fulfilled
    await page.fill('#ai-base', 'https://silent.test/v1');
    const t0w = Date.now();
    await page.click('#apikey-use');
    const gaveUp = await until(() => page.evaluate(() => /within 15 seconds/.test(document.querySelector('#apikey-status').textContent)), 25000);
    const waited = (Date.now() - t0w) / 1000;
    check('a check that gets no answer gives up after 15 s and says so', !!gaveUp && waited >= 14 && waited < 22, waited.toFixed(1) + ' s');
    check('the Use button works again after the time limit', !(await page.isDisabled('#apikey-use')));
    await page.selectOption('#ai-provider', 'ollama');
    check('Ollama asks for no key', !(await page.isVisible('#apikey-input')) && (await page.inputValue('#ai-base')) === 'http://localhost:11434/v1');
    await page.keyboard.press('Escape');

    // ---- Google Gemini with an AI Studio key, through its OpenAI-compatible endpoint ----
    const GKEY = 'AIza-test-good',
      gem = [];
    await page.route('https://generativelanguage.googleapis.com/**', async route => {
      const req = route.request(),
        url = new URL(req.url());
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
      const auth = req.headers().authorization || '';
      const json = { ...CORS, 'content-type': 'application/json' };
      // as Gemini answers a bad key: 400, the error inside an array
      if (auth !== 'Bearer ' + GKEY)
        return route.fulfill({
          status: 400,
          headers: json,
          body: JSON.stringify([{ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } }]),
        });
      if (url.pathname === '/v1beta/openai/models')
        return route.fulfill({
          status: 200,
          headers: json,
          body: JSON.stringify({
            object: 'list',
            data: ['models/gemini-x-pro', 'models/gemini-x-flash-lite', 'models/text-embedding-004', 'models/imagen-4.0-generate-001'].map(id => ({
              id,
              object: 'model',
              owned_by: 'google',
            })),
          }),
        });
      const raw = req.postDataBuffer();
      const body = JSON.parse(raw ? raw.toString() : await page.evaluate(() => window.__apiBodies.shift() || '{}'));
      if (raw) await page.evaluate(() => window.__apiBodies.shift());
      gem.push({ path: url.pathname, body });
      const last = body.messages[body.messages.length - 1];
      if (JSON.stringify(body.messages[body.messages.length - 1]).includes('PLEASE-FAIL'))
        return route.fulfill({
          status: 400,
          headers: json,
          body: JSON.stringify([{ error: { code: 400, message: 'Something specific went wrong', status: 'INVALID_ARGUMENT' } }]),
        });
      let out;
      if (body.messages[0].role === 'system') out = oaiSse('{"note":"ok"}');
      else if (last.role === 'tool') out = oaiSse('Cooler now.');
      else if (body.tools) {
        // Gemini sends the whole call in one chunk, with its thought signature in extra_content
        const ev = [];
        const ch = (delta, finish) => ev.push('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish || null }] }) + '\n\n');
        ch({
          role: 'assistant',
          tool_calls: [
            {
              id: 'g1',
              type: 'function',
              function: { name: 'set_adjustments', arguments: JSON.stringify({ values: { temp: -15 }, why: 'Cooler' }) },
              extra_content: { google: { thought_signature: 'sig-abc' } },
            },
          ],
        });
        ch({}, 'tool_calls');
        ev.push('data: [DONE]\n\n');
        out = ev.join('');
      } else out = oaiSse('Hello.');
      return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/event-stream' }, body: out });
    });
    await page.click('#b-more');
    await page.click('#m-apikey');
    // the user name a password manager files the key under follows the provider, with the events managers listen to
    await page.evaluate(() => {
      const u = document.querySelector('#apikey-form input[autocomplete="username"]');
      window.__userSeen = [];
      u.addEventListener('input', () => window.__userSeen.push(u.value));
    });
    await page.fill('#apikey-input', 'typed-for-another-provider');
    await page.selectOption('#ai-provider', 'gemini');
    check(
      'choosing Gemini files the key under Google Gemini, with an input event, and empties the key field',
      (await page.evaluate(() => window.__userSeen.at(-1))) === 'Google Gemini API key' &&
        (await page.evaluate(() => document.querySelector('#apikey-form input[autocomplete="username"]').getAttribute('value'))) === 'Google Gemini API key' &&
        (await page.inputValue('#apikey-input')) === '',
    );
    check(
      'Gemini asks for a key and a model, not an address',
      !(await page.isVisible('#ai-base')) &&
        (await page.isVisible('#apikey-input')) &&
        (await page.getAttribute('#apikey-input', 'placeholder')) === 'AIza…' &&
        (await page.isVisible('#ai-model')) &&
        (await page.isVisible('#ai-quick-model')),
    );
    await page.fill('#apikey-input', 'AIza-wrong');
    await page.click('#apikey-use');
    const gBad = await until(() => page.evaluate(() => /did not accept that key/.test(document.querySelector('#apikey-status').textContent)), 8000);
    check('a key Gemini refuses (400, error in an array) is named as a refused key', !!gBad, await page.textContent('#apikey-status'));
    await page.fill('#apikey-input', 'AIza-typing');
    check('typing another key clears the error', !/did not accept/.test(await page.textContent('#apikey-status')), await page.textContent('#apikey-status'));
    await page.fill('#apikey-input', GKEY);
    await page.press('#apikey-input', 'Tab'); // leaving the field (or a password manager filling it) loads the models
    await until(() => page.isVisible('#ai-model-pick'), 8000);
    check(
      'a key entered loads the models into a drop-down, before Use',
      /^2 models available/.test(await page.textContent('#apikey-status')),
      await page.textContent('#apikey-status'),
    );
    check(
      'Gemini’s models are offered without models/, and without embedding or image-generation models',
      await page.evaluate(
        () =>
          Array.from(document.querySelectorAll('#ai-model-pick option'))
            .filter(o => o.value && !o.value.startsWith('\u0000'))
            .map(o => o.value)
            .join(',') === 'gemini-x-flash-lite,gemini-x-pro',
      ),
    );
    await page.selectOption('#ai-quick-model-pick', { label: 'Other model…' });
    check('Other model… opens a field to type a name', await page.isVisible('#ai-quick-model'));
    await page.selectOption('#ai-model-pick', 'gemini-x-pro');
    await page.selectOption('#ai-quick-model-pick', 'gemini-x-flash-lite');
    check('picking a listed model closes it again', !(await page.isVisible('#ai-quick-model')));
    await page.click('#apikey-use');
    await until(() => page.evaluate(() => !!(window.__app.S.sample && window.__app.S.sample.viaKey)), 8000);
    check('the AI button says Gemini', (await page.textContent('#b-claude span')).trim() === 'Gemini');
    await page.evaluate(() => window.__app.ask('make it cooler'));
    const a3 = await until(
      () =>
        page.evaluate(
          () =>
            window.__app.last.ask && window.__app.last.ask.text === 'make it cooler' && window.__app.last.ask.outcome !== 'running' && window.__app.last.ask,
        ),
      20000,
    );
    check(
      'the Gemini ask finished with tools',
      a3 && a3.outcome === 'done' && a3.mode === 'tools',
      JSON.stringify(a3 && { outcome: a3.outcome, code: a3.code }),
    );
    check('the tool call set Temp', (await page.evaluate(() => window.__app.P.temp)) === -15);
    const gLabel = await page.evaluate(() => window.__app.S.cur.hist.at(-1).label);
    check('History names Gemini for its edit', /^Gemini: /.test(gLabel), gLabel);
    // a finished reply waits while the pointer is over it, then hides itself after its reading time (6 s for a short one)
    const stShown = () => page.evaluate(() => !document.querySelector('#ask-st').hidden);
    await page.hover('#ask-head');
    await sleep(7500);
    check('a finished reply stays while the pointer is over it', await stShown());
    await page.mouse.move(5, 5);
    const tLeave = Date.now();
    await until(async () => !(await stShown()), 12000);
    const hidAfter = (Date.now() - tLeave) / 1000;
    check('then it hides itself after its reading time', !(await stShown()) && hidAfter >= 5 && hidAfter < 10, hidAfter.toFixed(1) + ' s');
    const g2 = gem.find(c => c.body.messages.some(m => m.role === 'tool'));
    check(
      'requests go to the chat endpoint with the model, and the thought signature goes back with the call',
      gem[0].path === '/v1beta/openai/chat/completions' &&
        gem[0].body.model === 'gemini-x-pro' &&
        !!g2 &&
        g2.body.messages.some(
          m => m.role === 'assistant' && m.tool_calls && m.tool_calls[0].extra_content && m.tool_calls[0].extra_content.google.thought_signature === 'sig-abc',
        ),
    );
    if (!(await page.isVisible('#ask-in'))) await page.click('#b-claude'); // the panel opens from the AI button
    await page.fill('#ask-in', 'PLEASE-FAIL make it cooler');
    await page.press('#ask-in', 'Enter');
    const a4 = await until(
      () =>
        page.evaluate(
          () => window.__app.last.ask && /PLEASE-FAIL/.test(window.__app.last.ask.text) && window.__app.last.ask.outcome !== 'running' && window.__app.last.ask,
        ),
      20000,
    );
    await sleep(8000);
    check(
      'an error stays past the reading time, with the prompt kept to send again',
      (await stShown()) && /Gemini said/.test(await page.textContent('#ask-tx')) && (await page.inputValue('#ask-in')) === 'PLEASE-FAIL make it cooler',
    );
    check(
      'a failed ask shows what Gemini said',
      !!a4 && a4.outcome === 'error' && /Gemini said: “Something specific went wrong”/.test(a4.said || ''),
      JSON.stringify(a4),
    );
    await page.evaluate(() => window.__app.S.sample.json('name it', { modelTier: 'quick' }));
    check('the quick tier uses the model for quick tasks', gem[gem.length - 1].body.model === 'gemini-x-flash-lite');
    const g0 = await page.evaluate(() => window.__app.S.sample.json('plain', {}));
    check('the default tier uses the main model', g0 && g0.note === 'ok' && gem[gem.length - 1].body.model === 'gemini-x-pro');
    await page.reload({ waitUntil: 'load' });
    await until(() => page.evaluate(() => !!(window.__app && window.__app.S.cur)));
    await page.click('#b-more');
    await page.click('#m-apikey');
    check(
      'Gemini, its model and quick model are remembered, the key is not',
      (await page.inputValue('#ai-provider')) === 'gemini' &&
        (await page.inputValue('#ai-model')) === 'gemini-x-pro' &&
        (await page.inputValue('#ai-quick-model')) === 'gemini-x-flash-lite' &&
        (await page.evaluate(k => !JSON.stringify(localStorage).includes(k), GKEY)),
    );
    await page.fill('#apikey-input', GKEY);
    await page.press('#apikey-input', 'Tab');
    await until(() => page.isVisible('#ai-model-pick'), 8000);
    check(
      'when the list loads, the drop-downs select the remembered models',
      (await page.inputValue('#ai-model-pick')) === 'gemini-x-pro' && (await page.inputValue('#ai-quick-model-pick')) === 'gemini-x-flash-lite',
    );
    // a remembered model the list does not have: Other model…, with its name kept in the field
    await page.evaluate(() => {
      const all = JSON.parse(localStorage.getItem('lumens.aiProviders'));
      all.gemini.model = 'gemini-private-tune';
      localStorage.setItem('lumens.aiProviders', JSON.stringify(all));
    });
    await page.keyboard.press('Escape');
    await page.click('#b-more');
    await page.click('#m-apikey');
    await page.fill('#apikey-input', GKEY);
    await page.press('#apikey-input', 'Tab');
    await until(() => page.isVisible('#ai-model-pick'), 8000);
    check(
      'a remembered model the list lacks shows as Other model…, its name kept',
      (await page.inputValue('#ai-model-pick')) === '\u0000other' &&
        (await page.isVisible('#ai-model')) &&
        (await page.inputValue('#ai-model')) === 'gemini-private-tune',
    );
    await page.selectOption('#ai-provider', 'other');
    check(
      'each provider keeps its own address and model',
      (await page.inputValue('#ai-base')) === 'https://llm.test/v1' && (await page.inputValue('#ai-model')) === 'vision-tools-1',
    );
    await page.keyboard.press('Escape');

    // the model list: where it says what each model takes (OpenRouter), only those that read images and call tools;
    // an address with a query keeps it after the path
    const seen = [];
    await page.route('https://list.test/**', route => {
      seen.push(route.request().url());
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
      return route.fulfill({
        status: 200,
        headers: { ...CORS, 'content-type': 'application/json' },
        body: JSON.stringify({
          data: [
            { id: 'a/vision-tools', architecture: { input_modalities: ['text', 'image'] }, supported_parameters: ['tools', 'max_tokens'] },
            { id: 'b/text-only', architecture: { input_modalities: ['text'] }, supported_parameters: ['tools'] },
            { id: 'c/no-tools', architecture: { input_modalities: ['text', 'image'] }, supported_parameters: ['max_tokens'] },
          ],
        }),
      });
    });
    const listed = await page.evaluate(async () => {
      const { listModels } = await import('/js/core/openai-sample.js');
      return listModels('https://list.test/v1?api-version=1', '');
    });
    check(
      'a model list that names capabilities offers only models with images and tools',
      JSON.stringify(listed.models) === '["a/vision-tools"]',
      JSON.stringify(listed),
    );
    check(
      'an address with a query keeps it after the path',
      seen.some(u => u === 'https://list.test/v1/models?api-version=1'),
      seen.join(' '),
    );

    check('no page errors', !errs.length, errs.slice(0, 3).join(' | '));
  } catch (e) {
    check('ran without throwing', false, String((e && e.stack) || e));
  } finally {
    if (browser) await browser.close();
    if (srv) await srv.stop();
  }
}

for (const b of which.length ? which : ['chromium', 'firefox']) await run(b);
const failed = results.filter(r => !r).length;
console.log(failed ? failed + ' of ' + results.length + ' checks failed' : 'all ' + results.length + ' checks passed');
process.exit(failed ? 1 : 0);
