// The relay as Render installs it: relay/ alone in a temporary folder, render.yaml's buildCommand (npm ci --omit=dev) and
// startCommand, then its health check. Inside the repo Node would find a missing dependency in the root node_modules, and
// test:relay uses that one, so neither notices a relay/package-lock.json that is broken or out of step.
// usage: node tests/relay-install.mjs   (downloads two packages and theirs from the npm registry, or takes them from npm's cache)
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './serve-helper.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
  fail = (msg, info) => {
    console.log('FAIL ' + msg + (info ? '\n' + info : ''));
    process.exit(1);
  };
const service =
    fs
      .readFileSync(path.join(ROOT, 'render.yaml'), 'utf8')
      .split(/^ {2}- type: web/m)
      .find(s => /rootDir: relay/.test(s)) || '',
  key = k => (new RegExp('^\\s*' + k + ':\\s*(.+?)\\s*$', 'm').exec(service) || [])[1],
  build = key('buildCommand'),
  start = key('startCommand'),
  health = key('healthCheckPath');
if (!build || !start || !health) fail("render.yaml names the relay's build, start and health check", JSON.stringify({ build, start, health }));

const dir = path.join(tmpDir('vignette-relay-'), 'relay');
fs.cpSync(path.join(ROOT, 'relay'), dir, { recursive: true, filter: f => path.basename(f) !== 'node_modules' });
const b = spawnSync('sh', ['-c', build], { cwd: dir, encoding: 'utf8', timeout: 120000 });
if (b.status !== 0) fail(build, (b.stdout + b.stderr).slice(-2000));
console.log('PASS ' + build);

const port = await new Promise(r => {
  const s = net.createServer().listen(0, '127.0.0.1', () => {
    const p = /** @type {import('node:net').AddressInfo} */ (s.address()).port;
    s.close(() => r(p));
  });
});
const child = spawn('sh', ['-c', 'exec ' + start], {
  cwd: dir,
  env: { ...process.env, NODE_PATH: '', RELAY_TOKEN: 'a-token-for-this-test-only', HOST: '127.0.0.1', PORT: String(port) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let out = '',
  ok = false;
child.stdout.on('data', d => (out += d));
child.stderr.on('data', d => (out += d));
process.on('exit', () => child.kill('SIGKILL'));
for (let i = 0; i < 60 && !ok && child.exitCode === null; i++) {
  await new Promise(r => setTimeout(r, 250));
  ok = await fetch(`http://127.0.0.1:${port}${health}`).then(
    r => r.ok,
    () => false,
  );
}
if (!ok) fail(start + ' answers ' + health, out.slice(-2000));
console.log('PASS ' + start + ' answers ' + health);
process.exit(0);
