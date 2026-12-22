// Which build this is. Both run the same browser engine (src/engine/): Bluetooth, recording, trainer
// control, FTP test and .FIT all happen in a Chrome or Edge tab. What differs is who keeps the ride:
//   logger build   dashboard.html, served by logger/thinkrider_logger.py on this computer. It saves the
//                  ride to rides/ every second and shows it on a phone (backend/helper.ts)
//   website build  pnpm build:web, hosted on GitHub Pages: no logger, the ride stays in this browser
// build.mjs sets __WEB__; Vitest sets it to false (vitest.config.ts).
declare const __WEB__: boolean;

export const WEB: boolean = __WEB__;
