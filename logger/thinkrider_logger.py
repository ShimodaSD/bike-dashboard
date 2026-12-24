#!/usr/bin/env python3
"""
thinkrider_logger.py - the helper next to the training dashboard, on the computer by the bike.

The dashboard itself connects to the trainer and the heart-rate device, records the ride and controls
the trainer, in a Chrome or Edge tab (dashboard/src/engine/). This script does what a web page can't:

  1. Serves the dashboard at http://localhost:8000 and opens it in Chrome or Edge.
  2. Saves the ride while you ride: one second at a time   -> rides/<run>/session_1hz.csv
     the .FIT for Strava / Garmin Connect at Finish        -> rides/<run>/ride_<date>_<time>.fit
     and every Bluetooth packet as raw hex                 -> rides/<run>/raw_packets.csv
  3. Relays the ride to your phone, and its buttons back (--host 0.0.0.0).
  4. Keeps the Mac awake.
  5. Keeps your FTP results, climb feel and workout in config/, and the training log over rides/.
  6. Holds the Claude and Garmin keys (.env) and asks them when you press a button.

Usage
  macOS: double-click "Start X2Max.command" (no terminal typing needed)
  uv run logger/thinkrider_logger.py                 # save rides + open the dashboard
  uv run logger/thinkrider_logger.py --demo          # simulated ride, to try the dashboard
  uv run logger/thinkrider_logger.py --host 0.0.0.0  # also on a phone/tablet on the same Wi-Fi:
                                              # open the link it prints
                                              # (http://<PC-IP>:8000/?k=<key>; the key is in
                                              # config/phone_token, delete it for a new one)
  (8000 is the default port; if another program uses it, the next free one is picked.)
  Other options: --port 8001  --out rides/ride1  --no-browser  --allow-sleep

Keep the dashboard tab open while you ride: it is what records. If it closes, every second so far is
saved; open it again, connect the trainer and the ride carries on.
Ctrl+C, closing the window or Settings > Stop logger during a ride also finishes and saves it.
"""

import argparse
import asyncio
import os
import signal
import sys
from datetime import datetime

import training_log
from browser import open_dashboard
from coach import Coach
from env import load_env
from hub import Hub
from keep_awake import KeepAwake
from paths import APP_DIR, LOG_FILE, RIDES_DIR, ROOT, TOKEN_FILE
from ports import DEFAULT_PORT, pick_port
from ride_files import RideFiles
from settings_store import Settings
from web_access import lan_ip, phone_token
from web_server import handle_http


async def main_async(args):
    os.makedirs(args.out, exist_ok=True)
    load_env(os.path.join(ROOT, ".env"))       # ANTHROPIC_API_KEY, GARMIN_API_KEY
    hub = Hub(RideFiles(args.out), Settings(APP_DIR, demo=args.demo), demo=args.demo, coach=Coach())
    hub.log = training_log.TrainingLog(RIDES_DIR, LOG_FILE, hub)
    if args.demo:
        training_log.mark_demo(args.out)          # simulated rides stay out of the training log
    if args.host not in ("127.0.0.1", "localhost", "::1"):   # --phone: other devices need the key
        hub.token = phone_token(TOKEN_FILE)
    awake = KeepAwake()
    if not args.allow_sleep and awake.start():
        print("Keeping this Mac awake while the logger runs (--allow-sleep to turn off).")

    # Stop button on the dashboard, closing the launcher's Terminal window (SIGHUP) or
    # a kill (SIGTERM) all end like Ctrl+C: a ride in progress is saved.
    main_task = asyncio.current_task()
    loop = asyncio.get_running_loop()
    hub.quit = lambda: loop.call_later(0.3, main_task.cancel)
    for sig in (getattr(signal, "SIGHUP", None), signal.SIGTERM):
        if sig is not None:
            try:
                loop.add_signal_handler(sig, main_task.cancel)
            except (NotImplementedError, RuntimeError):
                pass                          # Windows

    server = await asyncio.start_server(lambda r, w: handle_http(r, w, hub), args.host, args.port)
    url = f"http://localhost:{args.port}"
    print(f"Dashboard: {url}  (Chrome or Edge)")
    if hub.token:
        ip = lan_ip() if args.host in ("0.0.0.0", "::") else args.host
        print(f"On your phone (same Wi-Fi): http://{ip or '<this-Mac-IP>'}:{args.port}/?k={hub.token}")
        print("  Only devices that opened this link can see or control the ride.")
    print(f"Saving to {args.out}/   -   Ctrl+C to stop")
    print("Keep the dashboard open while you ride: it records the ride.\n")
    if not args.no_browser:
        await asyncio.to_thread(open_dashboard, url)

    try:
        await asyncio.Event().wait()          # until Ctrl+C, Stop or the window closes
    finally:
        await hub.close()                     # the engine tab finishes the ride and sends its .FIT
        server.close()
        awake.close()
        h = hub.history
        if h:
            n = len(h)
            avg = sum(s.get("power_w") or 0 for s in h) / n
            print(f"\nRide: {n // 60}:{n % 60:02d}  avg {avg:.0f} W  "
                  f"{(h[-1].get('distance_m') or 0) / 1000:.2f} km  {h[-1].get('energy_kj') or 0:.0f} kJ")
        print(f"Files in {args.out}/ : " + ", ".join(sorted(os.listdir(args.out))))
        if hub.files.fit_path:
            print(f"Upload {os.path.basename(hub.files.fit_path)} to Strava (strava.com/upload/select) "
                  "or Garmin Connect (Import Data)")
        elif h:
            print("The dashboard was closed, so there is no .FIT yet. Next time you start the logger, "
                  "open Past rides, pick this ride and press Download .FIT.")


def main():
    p = argparse.ArgumentParser(description="Save rides from the training dashboard, and show it on this computer and phone")
    p.add_argument("--demo", action="store_true", help="simulate a ride (no trainer needed)")
    p.add_argument("--host", default="127.0.0.1", help="use 0.0.0.0 to view from phone/tablet")
    p.add_argument("--port", type=int, default=None,
                   help=f"dashboard port (default: {DEFAULT_PORT}, or the next free one if "
                   "something else, e.g. a Docker container, already uses it)")
    p.add_argument("--allow-sleep", action="store_true",
                   help="let the Mac sleep while the logger runs (by default it stays awake on macOS)")
    p.add_argument("--no-browser", action="store_true", help="don't open the dashboard automatically")
    p.add_argument("--out", default=os.path.join(ROOT, "rides", datetime.now().strftime("x2max_%Y%m%d_%H%M%S")),
                   help="output folder")
    args = p.parse_args()
    try:
        args.port = pick_port(args.host, args.port)
    except OSError as e:
        sys.exit(str(e))
    try:
        asyncio.run(main_async(args))
    except (KeyboardInterrupt, asyncio.CancelledError):
        pass


if __name__ == "__main__":
    main()
