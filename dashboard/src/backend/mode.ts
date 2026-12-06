// Which build this is. The logger's build (dashboard.html, served by logger/thinkrider_logger.py)
// talks to the logger over HTTP. The website build (pnpm build:web, hosted on GitHub Pages) has no
// logger: it connects to the trainer and heart-rate device itself, with Web Bluetooth (src/web/).
// build.mjs sets __WEB__; Vitest sets it to false (vitest.config.ts).
declare const __WEB__: boolean;

export const WEB: boolean = __WEB__;
