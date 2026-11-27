// Take a picture of a Shorts Studio page in a hidden Chrome, to check or show the screen without anyone
// having to open it. The server must be running.
//
//   node tools/shoot.js <path, e.g. /editor/?p=waterslides_demo> <out.png> [--size 1440x900] [--wait 4000]
//                       [--eval "javascript to run in the page before the picture"] [--scale 1.5]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from '../server/lib/config.js';
import { Cdp } from '../server/collector/cdp.js';

const args = process.argv.slice(2);
const opt = { size: '1440x900', wait: '4000', eval: '', scale: '1.5' };
const rest = [];
while (args.length) {
  const a = args.shift();
  if (a.startsWith('--')) opt[a.slice(2)] = args.shift();
  else rest.push(a);
}
const [page, out] = rest;
if (!page || !out) {
  console.error('Usage: node tools/shoot.js <path> <out.png> [--size WxH] [--wait ms] [--eval js] [--scale n]');
  process.exit(1);
}
const [width, height] = opt.size.split('x').map(Number);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const profile = path.join(cfg.localDir, 'cache', 'shoot_profile');
const chrome = spawn(cfg.chrome, ['--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--mute-audio', '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
const cdp = new Cdp(chrome.stdio[3], chrome.stdio[4]);
try {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => cdp.send(method, params, sessionId);
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: Number(opt.scale), mobile: false });
  await send('Page.enable');
  await send('Page.navigate', { url: `http://127.0.0.1:${cfg.port}${page}` });
  await sleep(Number(opt.wait));
  if (opt.eval) {
    const r = await send('Runtime.evaluate', { expression: `(async () => { ${opt.eval} })()`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`--eval failed: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    if (r.result?.value !== undefined) console.log(JSON.stringify(r.result.value));
    await sleep(1200);
  }
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
  console.log(`wrote ${out}`);
} finally {
  chrome.kill('SIGKILL');
}
