"""Which trainer and heart-rate device to use. Picked on the dashboard's device panel; the last
pick is kept in config/devices.json (in this repo) and reconnected automatically on the next start."""
import asyncio
import json
import os

import ble_scan
from ble_scan import adv_name, device_kind
from demo_ride import DEMO_FOUND
from paths import APP_DIR, DEVICES_FILE

ROLES = ("trainer", "hr")
KIND_ORDER = {"trainer": 0, "hr": 1, "other": 2}


def _read_json(path):
    try:
        with open(path) as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return None


class Devices:
    """A choice per role is {"mode": "auto" | "device" | "off", "address", "name"}.
    auto = take the first trainer / heart-rate broadcaster found (first start),
    device = that device only, off = don't connect."""

    def __init__(self, live, args, demo=False):
        self.live, self.demo = live, demo
        self.runners = {}                 # role -> coroutine function (connect + stay connected)
        self.tasks = {}
        self.locks = {r: asyncio.Lock() for r in ROLES}
        self.scan_task = None
        self.saved = {} if demo else (_read_json(DEVICES_FILE) or {})
        self.choice = {}
        for role in ROLES:
            c = self.saved.get(role)
            ok = (isinstance(c, dict) and c.get("mode") in ("auto", "device", "off")
                  and (c["mode"] != "device" or c.get("address")))
            self.choice[role] = dict(c) if ok else {"mode": "auto"}
        # command-line options win for this run (and are not saved unless they connect)
        if args.address:
            self.choice["trainer"] = {"mode": "device", "address": args.address, "name": None}
        elif args.name:
            self.choice["trainer"] = {"mode": "auto"}
        if args.no_hr:
            self.choice["hr"] = {**self.choice["hr"], "mode": "off"}
        elif args.hr_address:
            self.choice["hr"] = {"mode": "device", "address": args.hr_address, "name": None}
        elif args.hr_name:
            self.choice["hr"] = {"mode": "auto"}
        live.status["devices"] = self.choice
        live.status["scan"] = {"state": None, "found": []}

    def _save(self, role):
        if self.demo:
            return
        self.saved[role] = self.choice[role]
        try:
            os.makedirs(APP_DIR, exist_ok=True)
            with open(DEVICES_FILE, "w") as fh:
                json.dump(self.saved, fh, indent=2)
        except OSError as e:
            print(f"Could not save {DEVICES_FILE}: {e}")

    def start(self, role):
        if self.choice[role]["mode"] == "off":
            if role == "trainer":
                self.live.trainer_address = None
                self.live.set_status(state="off", connected=False, device=None)
            else:
                self.live.set_hr_status(state="off", device=None)
            return
        self.tasks[role] = asyncio.create_task(self.runners[role]())

    async def stop(self, role):
        t = self.tasks.pop(role, None)
        if t:
            t.cancel()
            await asyncio.gather(t, return_exceptions=True)

    async def set(self, role, choice):
        """Switch a role to another device, to auto, or off (disconnects first)."""
        async with self.locks[role]:
            await self.stop(role)
            self.choice[role] = choice
            self._save(role)
            self.start(role)
            self.live.broadcast("status", self.live.status)
        other = "hr" if role == "trainer" else "trainer"
        oc = self.choice[other]
        if (choice["mode"] == "device" and oc["mode"] != "off"
                and (oc.get("address") or "").lower() == choice["address"].lower()):
            await self.set(other, {**oc, "mode": "off"})      # one device can't be both

    def remember(self, role, address, name):
        """Called on connect: this device is the one to reconnect next time."""
        c = self.choice[role]
        if c.get("mode") != "device" or c.get("address") != address or c.get("name") != name:
            self.choice[role] = {"mode": "device", "address": address, "name": name}
            self._save(role)

    def scan(self):
        if not (self.scan_task and not self.scan_task.done()):
            self.scan_task = asyncio.create_task(self._scan())

    async def _scan(self, seconds=6):
        """On demand only (device panel open), so Bluetooth isn't kept scanning."""
        st = self.live.status
        st["scan"] = {"state": "scanning", "found": st["scan"].get("found", [])}
        self.live.broadcast("status", st)
        try:
            if self.demo:
                await asyncio.sleep(2)
                found = [dict(d) for d in DEMO_FOUND]
            else:
                async with ble_scan.BLE_LOCK:
                    res = await ble_scan.BleakScanner.discover(timeout=seconds, return_adv=True)
                found = []
                for dev, adv in res.values():
                    name = adv_name(dev, adv)
                    kind = device_kind(name, adv.service_uuids)
                    if name or kind != "other":            # skip anonymous beacons
                        found.append({"address": dev.address, "name": name or None,
                                      "rssi": adv.rssi, "kind": kind})
            found.sort(key=lambda d: (KIND_ORDER[d["kind"]], -(d["rssi"] or -999)))
            st["scan"] = {"state": "done", "found": found}
        except asyncio.CancelledError:
            raise
        except Exception as e:
            st["scan"] = {"state": "error", "error": str(e), "found": []}
        self.live.broadcast("status", st)

    async def close(self):
        if self.scan_task:
            self.scan_task.cancel()
        for role in ROLES:
            await self.stop(role)
