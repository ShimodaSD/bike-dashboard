#!/usr/bin/env python3
"""
thinkrider_logger.py - capture ALL Bluetooth LE data from a ThinkRider X2Max
(or a Tacx Flow Smart, or any FTMS / Cycling Power smart trainer)
(or any BLE smart trainer) and show a LIVE training dashboard in your browser.

What it does
  1. Connects to the trainer and heart-rate device picked on the dashboard
     (Devices panel; remembered in config/devices.json). First start: finds them by name.
  2. Dumps the full GATT table + every readable value      -> gatt_dump.json
  3. Subscribes to EVERY notify/indicate characteristic (incl. proprietary).
  4. Logs every packet as raw hex                          -> raw_packets.csv
  5. Decodes FTMS / Cycling Power / CSC / Heart Rate       -> decoded.csv
  6. Builds a 1-second training timeline                   -> session_1hz.csv
     and a FIT activity for Strava / Garmin Connect     -> ride_<date>_<time>.fit
     Heart rate can come from a 2nd BLE device (Garmin watch broadcasting HR).
  7. Serves a live dashboard at http://localhost:8000  (power, cadence, speed,
     HR, zones, NP/TSS, laps, live charts). Reconnects automatically if the
     trainer drops.
  8. Optional trainer control (off by default, a toggle on the dashboard):
     simulate a climb (grade) or hold a power (ERG) over FTMS. See trainer_control.py.
  9. Guided FTP test (a button on the dashboard); results are kept in
     config/ftp_tests.json. See ftp_test.py.

Requirements
  uv (https://docs.astral.sh/uv/) - `uv run` installs bleak from pyproject.toml.
  The dashboard is dashboard/dashboard.html (built from dashboard/src).

Usage
  macOS: double-click "Start X2Max.command" (no terminal typing needed)
  uv run logger/thinkrider_logger.py                 # find trainer, log + dashboard
  uv run logger/thinkrider_logger.py --demo          # fake ride, to try the dashboard
  uv run logger/thinkrider_logger.py --scan          # list nearby BLE devices
  uv run logger/thinkrider_logger.py --host 0.0.0.0  # open dashboard from a phone/tablet
                                              # on the same Wi-Fi: open the link it prints
                                              # (http://<PC-IP>:8000/?k=<key>; the key is in
                                              # config/phone_token, delete it for a new one)
  (8000 is the default port; if another program uses it, the next free one is picked.)
  uv run logger/thinkrider_logger.py --hr-name forerunner   # pick the HR watch/strap
  uv run logger/thinkrider_logger.py --autostart     # record without pressing Start
  uv run logger/thinkrider_logger.py --fit-from rides/x2max_...   # rebuild ride.fit from a CSV
  Other options: --name X2MAX  --address AA:BB:..  --port 8001  --out ride1
                 --duration 3600  --no-browser  --hr-address ..  --no-hr

Heart rate from a watch: on a Garmin Forerunner 165 turn on Broadcast Heart
Rate (hold UP > Settings > Sensors & Accessories > Wrist Heart Rate >
Broadcast Heart Rate, or add the Broadcast Heart Rate control to the controls
menu). The logger connects to it as a second Bluetooth device and keeps
reconnecting if it drops.

Press Start on the dashboard to begin recording, Pause to stop the clock for a
while, and Finish to end the ride:
Finish saves ride_<date>_<time>.fit, which you can download from the dashboard
and upload to Strava (strava.com/upload/select) or Garmin Connect (Import Data).
Ctrl+C during a ride also saves it.

IMPORTANT: a trainer usually accepts only ONE Bluetooth connection.
Close Zwift / ThinkRider app / Tacx Training app / MyWhoosh etc. (or use them over ANT+).
"""

import argparse
import asyncio
import csv
import os
import signal
import sys
import time
import webbrowser
from datetime import datetime

import ble_scan
import training_log
import workout_store
from ble_scan import BleakScanner, scan
from coach import Coach
from connections import hr_loop, trainer_loop
from decoders import DECODED_FIELDS
from demo_ride import demo_hr, demo_trainer
from device_choice import ROLES, Devices
from env import load_env
from fit_file import fit_from_csv
from ftp_test import FtpTests
from keep_awake import KeepAwake
from live_state import Live, ticker
from paths import FTP_TESTS_FILE, LOG_FILE, RIDES_DIR, ROOT, TOKEN_FILE, TRAINER_FILE, WORKOUT_FILE
from ports import DEFAULT_PORT, pick_port
from trainer_control import DemoControl, TrainerControl
from web_access import lan_ip, phone_token
from web_server import handle_http


async def main_async(args):
    ble_scan.BLE_LOCK = asyncio.Lock()
    os.makedirs(args.out, exist_ok=True)
    live = Live(args.out)
    live.port = args.port
    live.devices = devices = Devices(live, args, demo=args.demo)
    live.control = DemoControl(live) if args.demo else TrainerControl(live, sim_file=TRAINER_FILE)
    live.ftp_tests = FtpTests(live, FTP_TESTS_FILE, demo=args.demo)
    live.workout = workout_store.WorkoutStore(live, WORKOUT_FILE, demo=args.demo)
    load_env(os.path.join(ROOT, ".env"))       # ANTHROPIC_API_KEY, GARMIN_API_KEY
    live.coach = Coach()
    live.log = training_log.TrainingLog(RIDES_DIR, LOG_FILE, live)
    if args.demo:
        training_log.mark_demo(args.out)          # simulated rides stay out of the training log
    live.status["coach"] = live.coach.status()
    if args.host not in ("127.0.0.1", "localhost", "::1"):   # --phone: other devices need the key
        live.token = phone_token(TOKEN_FILE)
    t0 = time.monotonic()
    awake = KeepAwake()
    if not args.allow_sleep and awake.start():
        print("Keeping this Mac awake while the logger runs (--allow-sleep to turn off).")

    # Stop button on the dashboard, closing the launcher's Terminal window (SIGHUP) or
    # a kill (SIGTERM) all end like Ctrl+C: a ride in progress is saved.
    main_task = asyncio.current_task()
    loop = asyncio.get_running_loop()
    live.quit = lambda: loop.call_later(0.3, main_task.cancel)
    for sig in (getattr(signal, "SIGHUP", None), signal.SIGTERM):
        if sig is not None:
            try:
                loop.add_signal_handler(sig, main_task.cancel)
            except (NotImplementedError, RuntimeError):
                pass                          # Windows

    raw_f = open(os.path.join(args.out, "raw_packets.csv"), "w", newline="")
    dec_f = open(os.path.join(args.out, "decoded.csv"), "w", newline="")
    raw_w = csv.writer(raw_f)
    raw_w.writerow(["timestamp_utc", "elapsed_s", "service_uuid", "char_uuid",
                    "char_name", "handle", "length", "hex"])
    dec_w = csv.DictWriter(dec_f, fieldnames=DECODED_FIELDS, extrasaction="ignore")
    dec_w.writeheader()

    server = await asyncio.start_server(lambda r, w: handle_http(r, w, live),
                                        args.host, args.port)
    url = f"http://localhost:{args.port}"
    print(f"Dashboard: {url}")
    if live.token:
        ip = lan_ip() if args.host in ("0.0.0.0", "::") else args.host
        print(f"On your phone (same Wi-Fi): http://{ip or '<this-Mac-IP>'}:{args.port}/?k={live.token}")
        print("  Only devices that opened this link can see or control the ride.")
    print(f"Saving to {args.out}/   -   Ctrl+C to stop")
    if args.autostart or args.duration:
        live.start_ride()
    else:
        print("Press Start on the dashboard to begin recording, Finish to save the .FIT.")
    print()
    if not args.no_browser:
        webbrowser.open(url)

    if args.demo:
        devices.runners = {"trainer": lambda: demo_trainer(live, devices),
                           "hr": lambda: demo_hr(live, devices)}
    else:
        devices.runners = {"trainer": lambda: trainer_loop(args, live, devices, raw_w, dec_w, t0),
                           "hr": lambda: hr_loop(args, live, devices, raw_w, dec_w, t0)}
    for role in ROLES:
        devices.start(role)
    tasks = [asyncio.create_task(ticker(live, args.duration))]

    async def flusher():
        while True:
            await asyncio.sleep(2)
            raw_f.flush(); dec_f.flush()
    tasks.append(asyncio.create_task(flusher()))

    try:
        await tasks[0]                      # ticker ends only when --duration elapses
    finally:
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await live.control.close()        # trainer back to 0 %, control released
        awake.close()
        await devices.close()
        server.close()
        fit = live.finish_ride()          # Ctrl+C mid-ride still saves the .FIT
        raw_f.close(); dec_f.close(); live.close()
        h = live.history
        if h:
            n = len(h)
            avg = sum(s["power_w"] for s in h) / n
            print(f"\nRide: {n // 60}:{n % 60:02d}  avg {avg:.0f} W  "
                  f"{h[-1]['distance_m'] / 1000:.2f} km  {h[-1]['energy_kj']:.0f} kJ")
        print(f"Files in {args.out}/ : " + ", ".join(sorted(os.listdir(args.out))))
        if fit:
            print(f"Upload {os.path.basename(fit)} to Strava (strava.com/upload/select) "
                  "or Garmin Connect (Import Data)")


def main():
    p = argparse.ArgumentParser(description="Log all BLE data from a ThinkRider X2Max + live dashboard")
    p.add_argument("--scan", action="store_true", help="only list nearby BLE devices")
    p.add_argument("--demo", action="store_true", help="simulate a ride (no trainer needed)")
    p.add_argument("--name", help="part of the device name to match (default: think/x2)")
    p.add_argument("--address", help="exact BLE address (MAC on Win/Linux, UUID on macOS)")
    p.add_argument("--hr-name", help="part of the heart-rate device name, e.g. Forerunner "
                   "(default: any device broadcasting heart rate)")
    p.add_argument("--hr-address", help="exact BLE address of the heart-rate device (see --scan)")
    p.add_argument("--no-hr", action="store_true", help="don't look for a separate heart-rate device")
    p.add_argument("--autostart", action="store_true",
                   help="start recording right away instead of waiting for Start")
    p.add_argument("--fit-from", metavar="FOLDER",
                   help="only rebuild FOLDER/ride.fit from its session_1hz.csv, then exit")
    p.add_argument("--duration", type=float, default=0,
                   help="seconds to run, recording from the start (0 = until Ctrl+C)")
    p.add_argument("--scan-time", type=float, default=8, help="scan timeout in seconds")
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
    if args.fit_from:
        return fit_from_csv(args.fit_from)
    if not args.scan:
        try:
            args.port = pick_port(args.host, args.port)
        except OSError as e:
            sys.exit(str(e))
    if BleakScanner is None and not args.demo:
        sys.exit("bleak is not installed. Run with:  uv run logger/thinkrider_logger.py   (or try --demo)")
    try:
        asyncio.run(scan(args.scan_time) if args.scan else main_async(args))
    except (KeyboardInterrupt, asyncio.CancelledError):
        pass


if __name__ == "__main__":
    main()
