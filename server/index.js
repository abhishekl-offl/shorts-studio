// Shorts Studio server. Start with:  node server/index.js   (or double-click "Start Shorts Studio.command")
// Two halves register their routes here: the collector (find and save clips) and the editor (cut reels).
import path from 'node:path';
import { cfg, ROOT } from './lib/config.js';
import { createApp } from './lib/http.js';

const app = createApp({ port: cfg.port, extraOrigins: [`chrome-extension://${cfg.extensionId}`] });

for (const mod of ['./collector/api.js', './editor/api.js', './qc/api.js']) {
  let m;
  try {
    m = await import(mod);
  } catch (err) {
    // A half that is not built yet must not stop the other half from running.
    if (err.code === 'ERR_MODULE_NOT_FOUND' && String(err.message).includes(mod.replace('./', ''))) {
      console.warn(`skipped ${mod}: not built yet`);
      continue;
    }
    throw err;
  }
  await m.register(app, cfg);
}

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
