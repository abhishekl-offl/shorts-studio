#!/usr/bin/env node
// Check a finished Short before posting: black picture, gaps with no sound, long still pictures, loudness, length,
// size, other creators' marks, and words or graphics under YouTube's buttons.
//
//   node tools/check_video.js <video.mp4> [--project <id>] [--no-save] [--json]
//   node tools/check_video.js --project <id>          (the project's newest export)
//
// The report is saved beside the video as <video>.check.json (unless --no-save).
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from '../server/lib/config.js';
import { readJson } from '../server/lib/store.js';
import { checkVideo, latestExport, reportText } from '../server/qc/check.js';

const args = process.argv.slice(2);
const opt = { project: null, save: true, json: false, file: null };
while (args.length) {
  const a = args.shift();
  if (a === '--project') opt.project = args.shift();
  else if (a === '--no-save') opt.save = false;
  else if (a === '--json') opt.json = true;
  else opt.file = a;
}
const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};

let project = null;
if (opt.project) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/.test(opt.project)) fail('That is not a project name.');
  project = readJson(path.join(cfg.projectsDir, opt.project, 'project.json'), null);
  if (!project) fail(`No project called ${opt.project}.`);
}
const file = opt.file ? path.resolve(opt.file) : project ? latestExport(project.id) : null;
if (!file) fail('Give a video file, or --project <id> for its newest export.');
if (!fs.existsSync(file)) fail(`No video at ${file}`);

const rep = await checkVideo(file, { project, save: opt.save }).catch((err) => fail(err.message));
if (opt.json) console.log(JSON.stringify(rep, null, 1));
else {
  console.log(path.basename(file));
  console.log(reportText(rep));
  if (opt.save) console.log(`Saved ${file}.check.json`);
}
