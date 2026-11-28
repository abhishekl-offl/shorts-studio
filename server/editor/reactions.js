// The reaction library as the editor sees it: reaction clips and meme images the owner scored and tagged.
// The library itself (../reaction_library) is read only here. Its rules are in its README: read all of an
// item's `when` tags together, then weigh `score`; never use removed or untagged items.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from '../lib/config.js';
import { readJson, writeJson } from '../lib/store.js';

let cache = null; // {mtimeMs, data}

/** {how_to_pick, items: [usable reactions]}. Media are named with the rx: prefix (see resolveSrc). */
export function loadReactions() {
  const file = path.join(cfg.reactionLibrary, 'reactions.json');
  if (!fs.existsSync(file)) return { how_to_pick: [], items: [] };
  const mtimeMs = fs.statSync(file).mtimeMs;
  if (cache && cache.mtimeMs === mtimeMs) return cache.data;
  const lib = readJson(file, { how_to_pick: [], items: [] });
  const ref = (rel) => (rel ? `rx:${rel}` : null);
  const items = (lib.items || [])
    .filter((r) => !r.removed && Array.isArray(r.when) && r.when.length && r.file && fs.existsSync(path.join(cfg.reactionLibrary, r.file)))
    .map((r) => ({
      id: String(r.id),
      kind: r.kind === 'image' ? 'image' : 'clip',
      name: r.name || String(r.id),
      what: r.what || '',
      when: r.when,
      score: Number(r.score) || 0,
      place: ['over', 'after', 'both'].includes(r.place) ? r.place : 'both',
      audio: r.kind === 'image' ? null : ['keep', 'mute', 'either'].includes(r.audio) ? r.audio : 'either',
      has_sound: r.has_sound || null,
      green: !!r.green,
      src: ref(r.file),
      alpha: r.alpha_file && fs.existsSync(path.join(cfg.reactionLibrary, r.alpha_file)) ? ref(r.alpha_file) : null,
      still: ref(r.still || r.file),
      seconds: r.kind === 'image' ? null : Number(r.seconds) || null,
      width: Number(r.width) || null,
      height: Number(r.height) || null,
    }));
  const leads = readLeads();
  for (const r of items) if (r.alpha && leads[r.alpha]?.lead != null) r.lead = leads[r.alpha].lead;
  cache = { mtimeMs, data: { how_to_pick: lib.how_to_pick || [], items } };
  return cache.data;
}

// ---- where a green-screen cut-out becomes visible ----
// Some see-through clips are empty for their first seconds (a text that swipes in late). Over the picture such a
// clip has to start where something shows, or its slot shows nothing. Measured once per file and kept on disk.
const leadsFile = () => path.join(cfg.localDir, 'cache', 'reaction_leads.json');
const readLeads = () => readJson(leadsFile(), {});

function measureLead(file) {
  return new Promise((resolve) => {
    const W = 64;
    const child = spawn(cfg.ffmpeg, ['-v', 'error', '-c:v', 'libvpx-vp9', '-i', file, '-vf', `fps=10,scale=${W}:36,format=yuva420p,extractplanes=a`, '-f', 'rawvideo', 'pipe:1'], { stdio: ['ignore', 'pipe', 'ignore'] });
    const chunks = [];
    child.stdout.on('data', (d) => chunks.push(d));
    child.on('error', () => resolve(0));
    child.on('close', () => {
      const buf = Buffer.concat(chunks);
      const size = W * 36;
      for (let k = 0; k * size < buf.length; k++) {
        let on = 0;
        for (let i = k * size; i < (k + 1) * size && i < buf.length; i++) if (buf[i] > 128) on++;
        if (on / size > 0.01) return resolve(Math.round(Math.max(0, k / 10 - 0.1) * 100) / 100);
      }
      resolve(0);
    });
  });
}

let warming = null;
/** Measure every see-through clip once, in the background. */
export function warmReactionLeads() {
  warming ||= (async () => {
    const leads = readLeads();
    let changed = false;
    for (const r of loadReactions().items) {
      if (!r.alpha) continue;
      const file = path.join(cfg.reactionLibrary, r.alpha.slice(3));
      const mtime = fs.statSync(file).mtimeMs;
      if (leads[r.alpha]?.mtime === mtime) continue;
      leads[r.alpha] = { lead: await measureLead(file), mtime };
      changed = true;
    }
    if (changed) {
      writeJson(leadsFile(), leads);
      cache = null; // the next load picks the leads up
    }
  })();
  return warming;
}
