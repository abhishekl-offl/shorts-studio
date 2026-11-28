#!/usr/bin/env node
// Command line helpers, mostly for Claude when it builds a first cut or exports on the owner's word.
//
//   node cli.js new <id> --name "Title" [--format ranking] [--channel unreal|oops] <clip> [<clip> ...]
//        Start a project with the clips in order, each at full length. A clip is a clip library id
//        (for example ig_CbIDNhuBWcQ_2) or a media reference such as yt:research/x/clip.mp4.
//   node cli.js ranking <id> [--title "..."] [--style big|list] [--count down|up] [--off]
//        Make the reel a ranking: a title, and numbers worked out from the clip order (each clip is one entry).
//   node cli.js baseline <id>     Mark the project as it is now as the first cut handed to the owner.
//   node cli.js export <id>       Render the project to exports/ (the server must be running). This records the
//                                 cut as the owner's final cut, so run it only on his word.
//   node cli.js export <id> --check   A test render for your own checking: nothing is recorded or learned.
//   node cli.js list              List projects.
import path from 'node:path';
import { cfg } from './server/lib/config.js';
import { createProject, ensureBaseline, listProjects, loadProject, projectDir, saveProject } from './server/editor/projects.js';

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

function ranking() {
  const id = args.shift();
  if (!id) fail('Which project? node cli.js ranking <id> --title "..."');
  const p = loadProject(id);
  if (args.includes('--off')) delete p.ranking;
  else {
    p.ranking = { title: p.name || '', style: 'big', count: 'down', ...(p.ranking || {}) };
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--title') p.ranking.title = args[++i];
      else if (args[i] === '--style') p.ranking.style = args[++i] === 'list' ? 'list' : 'big';
      else if (args[i] === '--count') p.ranking.count = args[++i] === 'up' ? 'up' : 'down';
    }
  }
  saveProject(id, p);
  console.log(p.ranking ? `Ranking on for ${id}: "${p.ranking.title}", ${p.ranking.style} numbers, counting ${p.ranking.count}.` : `Ranking off for ${id}.`);
}

if (cmd === 'new') await newProject();
else if (cmd === 'ranking') ranking();
else if (cmd === 'baseline') {
  if (!args[0]) fail('Which project? node cli.js baseline <id>');
  ensureBaseline(args[0], { reset: true });
  console.log(`Baseline of ${args[0]} set to the project as it is now.`);
} else if (cmd === 'export') await exportProject();
else if (cmd === 'list') for (const p of listProjects()) console.log(`${p.id}\t${p.seconds.toFixed(1)} s\t${p.name}`);
else fail('Commands: new, ranking, baseline, export, list. See the top of cli.js.');
