// A tiny static server for the website build (web-dist/), for the web end-to-end tests.
//   node test/e2e-web/serve.mjs 8766
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const port = Number(process.argv[2] || 8766);
createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  if (path !== '/' && path !== '/index.html') { res.writeHead(404).end('not found'); return; }
  try {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(await readFile('web-dist/index.html'));
  } catch {
    res.writeHead(500).end('web-dist/index.html not found: run pnpm build:web');
  }
}).listen(port, '127.0.0.1');
