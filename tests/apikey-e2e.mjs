// Claude with your own API key: More > Claude API key checks the key, keeps it in memory only, and the Claude panel then
// works through the Messages API with tools (the stream, a tool call that moves a slider, the reply), JSON requests, a
// refused key and Forget. api.anthropic.com is faked with page.route, so no key or network is needed.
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

async function run(name) {
  current = name;
  let srv, browser;
  try {
    srv = await startServer({ port: PORT, photos: tmpDir('vignette-key-'), exports: tmpDir('vignette-key-exports-') });
    browser = await launch(name);
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(String(e)));
    await exposeHooks(page);
    await page.addInitScript(() => {
      try {
        localStorage.setItem('lumens.inviteOff', 'true');
      } catch (e) {}
      // keep each Messages API request body, in order, for the route below
      window.__apiBodies = [];
      const f = window.fetch;
      window.fetch = function (u, o) {
        if (String(u).startsWith('https://api.anthropic.com/v1/messages') && o && typeof o.body === 'string') window.__apiBodies.push(o.body);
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
