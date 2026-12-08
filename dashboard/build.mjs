// Builds a single self-contained page (React and uPlot bundled inline, no internet needed).
//   pnpm build        dashboard.html for the logger (logger/thinkrider_logger.py serves it)
//   pnpm build:web    web-dist/index.html, the website: Bluetooth in the browser, no logger
//                     (backend/mode.ts; published to GitHub Pages by .github/workflows/pages.yml)
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const web = process.argv.includes('--web');
const r = await build({
  entryPoints: ['src/main.tsx'], bundle: true, minify: true, write: false, outdir: 'out',
  format: 'iife',
  // ES2022 runs in every browser this page supports (Chrome / Edge for the website, current Safari
  // and Chrome for the logger), so modern syntax ships as it is, without down-levelling.
  target: 'es2022', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"', __WEB__: String(web) },
});
const out = ext => r.outputFiles.find(f => f.path.endsWith(ext))?.text || '';
const js = out('.js').replace(/<\/script/gi, '<\\/script');
// CSS imported by the code (uPlot's), then the dashboard's own so its rules win
const css = out('.css') + readFileSync('src/style.css', 'utf8');
// Sprint b logo as the tab icon, inlined so the page stays a single offline file.
const icon = 'data:image/svg+xml,' + encodeURIComponent(readFileSync('src/brand/logo.svg', 'utf8').trim());
// Content Security Policy: only this page's own inline script and style run (by hash), nothing loads
// from other sites, and Trusted Types blocks HTML-string sinks (innerHTML...). The one policy it allows
// lets DOMParser read workout and ride files as XML (src/util/xml.ts).
// data: / blob: images are the tab icon, the select chevron and downloads made in the page.
const sha = text => `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;
const styleText = `\n${css}`;
const csp = [
  "default-src 'self'", `script-src ${sha(js)}`, `style-src 'self' ${sha(styleText)}`,
  "img-src 'self' data: blob:", "connect-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'none'",
  "require-trusted-types-for 'script'", "trusted-types x2max-xml",   // util/xml.ts
].join('; ');
const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="theme-color" content="#111513">
<title>Bike Live Training</title>
${web ? '<meta name="description" content="Live training dashboard for a smart trainer: connects over Bluetooth in Chrome or Edge, records the ride and saves a .FIT for Strava.">\n' : ''}<link rel="icon" type="image/svg+xml" href="${icon}">
<!-- Generated file. Edit dashboard/src/, then run: cd dashboard && pnpm ${web ? 'build:web' : 'build'} -->
<style>${styleText}</style>
</head>
<body>
<div id="root"></div>
<script>${js}</script>
</body>
</html>
`;
const file = web ? 'web-dist/index.html' : 'dashboard.html';
if (web) mkdirSync('web-dist', { recursive: true });
writeFileSync(file, html);
console.log(file, (js.length / 1024).toFixed(0), 'KB js');
