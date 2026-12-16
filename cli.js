#!/usr/bin/env node
// Command line helpers, mostly for Claude when it builds a first cut or exports for the owner.
//
//   node cli.js new <id> --name "Title" [--format ranking] [--channel unreal|oops] <clip> [<clip> ...]
//        Start a project with the clips in order, each at full length. A clip is a clip library id
//        (made from the file name, for example dog_on_ice) or a media reference such as clip:media/dog_on_ice.mp4.
//   node cli.js ranking <id> [--title "..."] [--style big|list] [--count down|up] [--off]
//        Make the reel a ranking: a title, and numbers worked out from the clip order (each clip is one entry).
//        A new ranking gets the list 1, 2, 3, 6, 4 (filled from the bottom) and its format's look; --count drops
//        the list for a countdown (or a count up).
//   node cli.js baseline <id>     Mark the project as it is now as the first cut handed to the owner.
//   node cli.js export <id>       Render the project to exports/ (the server must be running). This records the
//                                 cut as the owner's final cut, so run it only when asked to.
//   node cli.js export <id> --check   A test render for your own checking: nothing is recorded or learned.
//   node cli.js list              List projects.
//   node cli.js ai list [--all]   Clips nobody has judged for AI yet (every clip with --all), one JSON line each:
//                                 id, file, seconds.
//   node cli.js ai sheet <id> [<id> ...]   12 frames of each clip on one picture in local/ai_sheets/, to look at.
//   node cli.js ai set <id> ai|real|unsure "why"   Save Claude's verdict (through the server when it is running,
//                                 so it never races the owner's own edits). The owner's own answer, if there is one, stays.
import fs from 'node:fs';
import path from 'node:path';
import { AI_STATUSES, Library } from './server/library/library.js';
import { cfg } from './server/lib/config.js';
import { ffmpeg, probe } from './server/lib/ff.js';
import { readJson, withLock } from './server/lib/store.js';
import { createProject, ensureBaseline, listProjects, loadProject, projectDir, saveProject } from './server/editor/projects.js';
import { LIST_NUMBERS, layoutFor } from './web/editor/model.js';

const [cmd, ...args] = process.argv.slice(2);
const base = `http://127.0.0.1:${cfg.port}`;
const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};

async function newProject() {
  const id = args.shift();
  if (!id) fail('Give the project an id, for example: node cli.js new dog_fails_01 --name "Dog fails" <clips>');
  const opt = { name: id, format: 'ranking', channel: 'unreal' };
  const clips = [];
  while (args.length) {
    const a = args.shift();
    if (a === '--name') opt.name = args.shift();
    else if (a === '--format') opt.format = args.shift();
    else if (a === '--channel') opt.channel = args.shift();
    else clips.push(a);
  }
  try {
    const p = await createProject({ id, ...opt, clips });
    const seconds = p.tracks[0].items.reduce((n, it) => n + it.out - it.in, 0);
    console.log(`Created ${path.join(projectDir(id), 'project.json')} with ${clips.length} clips (${seconds.toFixed(1)} s). Open ${base}/editor/?p=${id}`);
  } catch (err) {
    fail(err.message);
  }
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

// Is a clip AI-made? Claude looks at the sheets and saves a verdict; the library shows it on every clip.
async function ai() {
  const sub = args.shift();
  const lib = new Library(cfg.clipLibrary);
  if (sub === 'list') {
    const all = args.includes('--all');
    const todo = lib.all().filter((c) => !c.missing && (all || !c.ai));
    for (const c of todo) {
      const line = { id: c.id, file: c.file, seconds: Math.round((c.media?.duration || 0) * 10) / 10 };
      console.log(JSON.stringify(all ? { ...line, ai: c.ai || null } : line));
    }
    if (!todo.length) console.log(all ? 'No clips.' : 'Every clip has been checked.');
    return;
  }
  if (sub === 'sheet') {
    if (!args.length) fail('Which clips? node cli.js ai sheet <id> [<id> ...]');
    const dir = path.join(cfg.localDir, 'ai_sheets');
    fs.mkdirSync(dir, { recursive: true });
    for (const id of args) {
      const c = lib.get(id);
      if (!c || c.missing) {
        console.log(`${id}: ${c ? 'the file is missing' : 'no such clip'}`);
        continue;
      }
      const file = path.join(cfg.clipLibrary, c.file);
      const out = path.join(dir, `${id}.jpg`);
      try {
        const seconds = c.media?.duration || (await probe(file)).duration || 1;
        const vf = /\.(jpe?g|png)$/i.test(c.file) ? 'scale=720:-2' : `fps=12/${seconds.toFixed(3)},scale=360:-2,tile=4x3`;
        await ffmpeg(['-i', file, '-vf', vf, '-frames:v', '1', '-q:v', '3', out]);
        console.log(out);
      } catch (err) {
        console.log(`${id}: no sheet (${String(err.message).split('\n')[0]})`); // one bad file does not stop the rest
      }
    }
    return;
  }
  if (sub === 'set') {
    const [id, status, ...rest] = args;
    const why = rest.join(' ').trim();
    if (!id || !AI_STATUSES.includes(status) || !why) fail(`node cli.js ai set <id> ${AI_STATUSES.join('|')} "why"`);
    try {
      const r = await fetch(`${base}/api/clips/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ai_check: { status, why } }) });
      const j = await r.json();
      if (!r.ok) fail(`${id}: ${j.error}`);
    } catch (err) {
      if (err.cause?.code !== 'ECONNREFUSED') throw err;
      // the server is not running: several "ai set" at once still write one at a time
      if (!withLock(lib.file, () => lib.setAiByClaude(id, status, why))) fail(`${id}: no such clip`);
    }
    console.log(`${id}: ${status}. ${why}`);
    return;
  }
  fail('ai commands: list [--all], sheet <id> [<id> ...], set <id> ai|real|unsure "why". See the top of cli.js.');
}

function ranking() {
  const id = args.shift();
  if (!id) fail('Which project? node cli.js ranking <id> --title "..."');
  const p = loadProject(id);
  if (args.includes('--off')) delete p.ranking;
  else {
    // a new one: the format's look (a list in a ranking) and the list of numbers; an old one keeps its own
    const fresh = p.ranking ? {} : { numbers: [...LIST_NUMBERS] };
    p.ranking = { title: p.name || '', style: layoutFor(readJson(path.join(cfg.dataDir, 'layout.json'), {}), p).rank_style || 'big', count: 'down', ...fresh, ...(p.ranking || {}) };
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--title') p.ranking.title = args[++i];
      else if (args[i] === '--style') p.ranking.style = args[++i] === 'list' ? 'list' : 'big';
      else if (args[i] === '--count') {
        p.ranking.count = args[++i] === 'up' ? 'up' : 'down';
        delete p.ranking.numbers; // counting is for a ranking without the list
      }
    }
  }
  saveProject(id, p);
  const order = p.ranking?.numbers ? `the list ${p.ranking.numbers.join(', ')} filled from the bottom` : `counting ${p.ranking?.count}`;
  console.log(p.ranking ? `Ranking on for ${id}: "${p.ranking.title}", ${p.ranking.style} numbers, ${order}.` : `Ranking off for ${id}.`);
}

if (cmd === 'new') await newProject();
else if (cmd === 'ranking') ranking();
else if (cmd === 'baseline') {
  if (!args[0]) fail('Which project? node cli.js baseline <id>');
  ensureBaseline(args[0], { reset: true });
  console.log(`Baseline of ${args[0]} set to the project as it is now.`);
} else if (cmd === 'export') await exportProject();
else if (cmd === 'ai') await ai();
else if (cmd === 'list') for (const p of listProjects()) console.log(`${p.id}\t${p.seconds.toFixed(1)} s\t${p.name}`);
else fail('Commands: new, ranking, baseline, export, list, ai. See the top of cli.js.');
