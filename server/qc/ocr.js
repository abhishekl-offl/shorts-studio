// Read words in pictures with Apple's Vision framework, through the small Swift program in tools/ocr.swift.
// It is built on first use into local/bin/ocr (a few seconds) and rebuilt when the .swift file changes.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cfg, ROOT } from '../lib/config.js';
import { run } from '../lib/ff.js';

const SOURCE = path.join(ROOT, 'tools', 'ocr.swift');
const binary = () => path.join(cfg.localDir, 'bin', 'ocr');

let building = null;

/** The path of the built text reader, building it first if needed. */
export async function ocrBinary() {
  building ||= (async () => {
    const bin = binary();
    const stamp = `${bin}.source-sha1`;
    const sha = crypto.createHash('sha1').update(fs.readFileSync(SOURCE)).digest('hex');
    if (fs.existsSync(bin) && fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === sha) return bin;
    fs.mkdirSync(path.dirname(bin), { recursive: true });
    const r = await run('swiftc', ['-O', SOURCE, '-o', bin], { timeoutMs: 240000 });
    if (r.code !== 0) throw new Error(`Could not build the text reader (tools/ocr.swift): ${r.stderr.trim().split('\n').slice(-3).join(' ')}`);
    fs.writeFileSync(stamp, sha);
    return bin;
  })();
  try {
    return await building;
  } catch (err) {
    building = null; // try again next time
    throw err;
  }
}

/**
 * Words found in each picture: [{file, w, h, text: [{t, c, box: [x, y, w, h] as fractions, origin top left]}]}.
 * A picture that cannot be read comes back with {file, error} and no text.
 */
export async function ocrImages(files) {
  if (!files.length) return [];
  const bin = await ocrBinary();
  const r = await run(bin, files, { timeoutMs: 180000 });
  const out = [];
  for (const line of r.stdout.split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* a torn line: skip it */
    }
  }
  if (!out.length && r.code !== 0) throw new Error(`The text reader failed: ${r.stderr.trim().slice(-300)}`);
  return out;
}
