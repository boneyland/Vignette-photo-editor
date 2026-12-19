// Starts serve.mjs for the browser suites, and owns the temp folders they make.
//   startServer({ port, photos, exports, args })  resolves once the child prints its "Vignette on" line, so it is the child that listens.
//     It throws when the port is already taken (a developer's own `node serve.mjs`, another worktree's run), when the child exits early
//     (its stderr is in the message), or when it is silent for 15 s. Returns { stop() }.
//   tmpDir(prefix)  a fresh folder under the OS temp folder, removed when the process ends.
// A process-level cleanup kills every server still running and removes every folder, on a normal end, an uncaught error, Ctrl-C or SIGTERM,
// so a suite that fails before its own `finally` (or never reaches it) leaves nothing behind on 8080 for the next run to test by mistake.
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SERVE = new URL('../serve.mjs', import.meta.url).pathname;
const live = new Set(),
  dirs = new Set();

process.on('exit', () => {
  for (const c of live)
    try {
      c.kill('SIGKILL');
    } catch (e) {}
  for (const d of dirs)
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch (e) {}
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(sig === 'SIGINT' ? 130 : 143));

export function tmpDir(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.add(d);
  return d;
}

const portFree = port =>
  new Promise(resolve => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });

// A suite starts its own webmcp-local-relay. When the port is taken (a developer's own relay, which AGENTS.md has them run on 9333),
// the new relay joins that one instead of failing, and the suite drives the tools of whatever tab that relay serves.
// It waits up to 5 s first, since the relay of the previous browser's run may still be closing.
export async function relayPortFree(port) {
  for (let t = Date.now(); Date.now() - t < 5000; await new Promise(r => setTimeout(r, 250))) if (await portFree(port)) return;
  throw new Error(
    `relay port ${port} is already in use: probably your own relay, and the suite would drive that one's tabs instead. Stop it, or run with RELAY_PORT=<free port>.`,
  );
}

export async function startServer({ port, photos, exports, args = [] }) {
  if (!(await portFree(port)))
    throw new Error(
      `port ${port} is already in use: something else is serving there, and the suite would test that instead. Stop it, or run with PORT=<free port>.`,
    );
  const child = spawn('node', [SERVE, '--port', String(port), '--photos', photos, '--exports', exports, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  live.add(child);
  let out = '',
    err = '',
    exited = false;
  child.stderr.on('data', d => {
    err = (err + d).slice(-2000);
  });
  const gone = new Promise(r =>
    child.once('exit', (code, sig) => {
      exited = true;
      live.delete(child);
      r({ code, sig });
    }),
  );
  const listening = new Promise(r =>
    child.stdout.on('data', d => {
      out = (out + d).slice(-2000);
      if (out.includes('Vignette on')) r();
    }),
  );
  const first = await Promise.race([listening.then(() => 'up'), gone, new Promise(r => setTimeout(r, 15000, 'timeout'))]);
  if (first !== 'up') {
    child.kill('SIGKILL');
    throw new Error(
      first === 'timeout'
        ? `serve.mjs printed nothing for 15 s on port ${port}`
        : `serve.mjs exited at once (code ${first.code}, signal ${first.sig}): ${err.trim() || out.trim() || 'no output'}`,
    );
  }
  child.stdout.on('data', () => {}); // keep draining so a chatty server cannot fill the pipe and stall
  return {
    async stop() {
      if (exited) return;
      child.kill();
      await Promise.race([gone, new Promise(r => setTimeout(r, 3000))]);
      if (!exited) child.kill('SIGKILL');
    },
  };
}
