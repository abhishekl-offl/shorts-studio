// Shorts Studio server. Start with:  node server/index.js   (or double-click "Start Shorts Studio.command")
// Three parts register their routes here: the clip library, the editor, and the checks.
import path from 'node:path';
import { cfg, ROOT } from './lib/config.js';
import { createApp } from './lib/http.js';
import * as editor from './editor/api.js';
import * as library from './library/api.js';
import * as checks from './qc/api.js';

const app = createApp({ port: cfg.port });

for (const mod of [library, editor, checks]) await mod.register(app, cfg);
app.static('/', path.join(ROOT, 'web'));

try {
  await app.listen();
} catch (err) {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${cfg.port} is already in use. Shorts Studio may already be running: open http://127.0.0.1:${cfg.port}/`);
    process.exit(1);
  }
  throw err;
}
console.log(`Shorts Studio is running: http://127.0.0.1:${cfg.port}/`);
