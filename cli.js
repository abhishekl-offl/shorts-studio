#!/usr/bin/env node
// Command line helpers, mostly for Claude when it builds a first cut or exports on the owner's word.
//
//   node cli.js new <id> --name "Title" [--format ranking] <clip> [<clip> ...]
//        Start a project with the clips in order, each at full length. A clip is a clip library id
//        (for example ig_CbIDNhuBWcQ_2) or a media reference such as yt:research/x/clip.mp4.
//   node cli.js baseline <id>     Mark the project as it is now as the first cut handed to the owner.
//   node cli.js export <id>       Render the project to exports/ (the server must be running). This records the
//                                 cut as the owner's final cut, so run it only on his word.
//   node cli.js export <id> --check   A test render for your own checking: nothing is recorded or learned.
//   node cli.js list              List projects.
import fs from 'node:fs';
import path from 'node:path';
import { cfg, resolveSrc } from './server/lib/config.js';
import { probe } from './server/lib/ff.js';
import { readJson } from './server/lib/store.js';
import { ensureBaseline, listProjects, projectDir, saveProject } from './server/editor/projects.js';

const [cmd, ...args] = process.argv.slice(2);
const base = `http://127.0.0.1:${cfg.port}`;
const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};

async function newProject() {
  const id = args.shift();
  if (!id) fail('Give the project an id, for example: node cli.js new dog_fails_01 --name "Dog fails" <clips>');
  const opt = { name: id, format: 'ranking' };
  const clips = [];
  while (args.length) {
    const a = args.shift();
    if (a === '--name') opt.name = args.shift();
    else if (a === '--format') opt.format = args.shift();
    else clips.push(a);
  }
  if (!clips.length) fail('List at least one clip.');
  if (fs.existsSync(path.join(projectDir(id), 'project.json'))) fail(`Project ${id} already exists.`);
  const library = readJson(path.join(cfg.clipLibrary, 'clips.json'), []);
  const byId = new Map((Array.isArray(library) ? library : library.clips || []).map((c) => [c.id, c]));
  const items = [];
  let start = 0;
  for (const [i, ref] of clips.entries()) {
    const clip = byId.get(ref);
    const src = clip ? `clip:${clip.file}` : ref;
    const info = await probe(resolveSrc(src));
    if (!info.hasVideo) fail(`${ref} has no picture.`);
    const wide = info.width / info.height > (1080 / 1920) * 1.25; // a landscape or square clip: show all of it rather than crop
    items.push({ id: `v${i + 1}`, type: 'clip', src, in: 0, out: Math.round(info.duration * 1000) / 1000, start, gain_db: 0, ...(wide ? { fit: 'contain' } : {}), label: clip ? `${i + 1}. ${clip.category}${clip.source?.username ? ` @${clip.source.username}` : ''}` : `Clip ${i + 1}`, ...(clip ? { clip_id: clip.id } : {}) });
    start += info.duration;
  }
  saveProject(id, {
    version: 1,
    id,
    name: opt.name,
    format: opt.format,
    width: 1080,
    height: 1920,
    fps: 30,
    brief: {},
    tracks: [
      { id: 'video', type: 'video', name: 'Video', items },
      { id: 'text', type: 'text', name: 'Text', items: [] },
      { id: 'voice', type: 'audio', role: 'voice', name: 'Voice', items: [] },
      { id: 'music', type: 'audio', role: 'music', name: 'Music', items: [] },
      { id: 'sfx', type: 'audio', role: 'sfx', name: 'Sound effects', items: [] },
    ],
  });
  console.log(`Created ${path.join(projectDir(id), 'project.json')} with ${items.length} clips (${start.toFixed(1)} s). Open ${base}/editor/?p=${id}`);
}

async function exportProject() {
  const id = args[0];
  if (!id) fail('Which project? node cli.js export <id>');
  let job;
  try {
    const r = await fetch(`${base}/api/projects/${id}/export${args.includes('--check') ? '?check=1' : ''}`, { method: 'POST' });
    const j = await r.json();
    if (!r.ok) fail(j.error);
    job = j.job;
  } catch {
    fail(`Shorts Studio is not running on ${base}. Start it first (node server/index.js).`);
  }
  for (;;) {
    await new Promise((r) => setTimeout(r, 1000));
    const s = await (await fetch(`${base}/api/exports/${job}`)).json();
    process.stdout.write(`\r${Math.round(s.progress * 100)}%  `);
    if (s.state === 'failed') fail(`\nExport failed: ${s.error}`);
    if (s.state === 'done') return console.log(`\n${s.file}`);
  }
}

if (cmd === 'new') await newProject();
else if (cmd === 'baseline') {
  if (!args[0]) fail('Which project? node cli.js baseline <id>');
  ensureBaseline(args[0], { reset: true });
  console.log(`Baseline of ${args[0]} set to the project as it is now.`);
} else if (cmd === 'export') await exportProject();
else if (cmd === 'list') for (const p of listProjects()) console.log(`${p.id}\t${p.seconds.toFixed(1)} s\t${p.name}`);
else fail('Commands: new, baseline, export, list. See the top of cli.js.');
