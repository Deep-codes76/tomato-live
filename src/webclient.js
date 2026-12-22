// Serves the web client from client/ with no build step.
// .jsx files are converted to plain JS on request (sucrase, pure JS); React and Leaflet come from the import map in client/index.html.
import express from 'express';
import { transform } from 'sucrase';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const clientDir = fileURLToPath(new URL('../client/', import.meta.url));
const cache = new Map(); // file -> { mtime, code }

export function webClient(app) {
  if (!existsSync(path.join(clientDir, 'index.html'))) return;

  app.get(/^\/src\/.+\.jsx$/, (req, res, next) => {
    const file = path.join(clientDir, path.normalize(req.path));
    if (!file.startsWith(path.join(clientDir, 'src') + path.sep) || !existsSync(file)) return next();
    const mtime = statSync(file).mtimeMs;
    let hit = cache.get(file);
    if (!hit || hit.mtime !== mtime) {
      try {
        const code = transform(readFileSync(file, 'utf8'), { transforms: ['jsx'], jsxRuntime: 'automatic', production: true, filePath: file }).code;
        hit = { mtime, code };
        cache.set(file, hit);
      } catch (e) { return res.status(500).type('js').send(`throw new Error(${JSON.stringify(`${req.path}: ${e.message}`)});`); }
    }
    res.set('Cache-Control', 'no-cache').type('js').send(hit.code);
  });

  app.use('/src', express.static(path.join(clientDir, 'src'), { index: false, maxAge: 0 }));
  app.get('/favicon.svg', (_q, res, next) => existsSync(path.join(clientDir, 'favicon.svg')) ? res.sendFile(path.join(clientDir, 'favicon.svg')) : next());
  // Browsers get the app; API clients (Accept: json or */*) still get the JSON at GET /.
  app.use((req, res, next) => {
    if (req.method !== 'GET' || /^\/(api|docs|openapi\.json|health)(\/|$)/.test(req.path)) return next();
    if (req.accepts(['json', 'html']) !== 'html') return next();
    res.sendFile(path.join(clientDir, 'index.html'));
  });
}
