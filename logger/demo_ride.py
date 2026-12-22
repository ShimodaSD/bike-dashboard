"""Demo ride (no trainer needed): simulated devices, so the device panel works too."""
from __future__ import annotations

import asyncio
import random
from typing import TYPE_CHECKING

from live_state import Live

if TYPE_CHECKING:                         # device_choice imports this module
    from device_choice import Devices

DEMO_FOUND = [
    {"address": "DEMO-X2MAX", "name": "X2Max (demo)", "rssi": -54, "kind": "trainer"},
    {"address": "DEMO-FR165", "name": "Forerunner 165 (demo)", "rssi": -61, "kind": "hr"},
    {"address": "DEMO-HRM", "name": "HRM-Dual (demo)", "rssi": -83, "kind": "hr"},
    {"address": "DEMO-SPEAKER", "name": "Living room speaker", "rssi": -72, "kind": "other"},
]


def _demo_device(choice, default):
    return next((d for d in DEMO_FOUND if d["address"] == choice.get("address")), default)


async def demo_trainer(live: Live, devices: Devices):
    dev = _demo_device(devices.choice["trainer"], DEMO_FOUND[0])
    live.set_status(state="searching", connected=False, device=dev["name"])
    await asyncio.sleep(1.5)
    live.trainer_address = dev["address"]
    devices.remember("trainer", dev["address"], dev["name"])
    live.set_status(state="demo", connected=True, device=dev["name"])
    ctl = live.control
    if ctl:
        ctl.attach()
    t = 0
    try:
        while True:
            if t < 300:
                target = 110 + 90 * t / 300                # warm-up ramp
            else:
                c = (t - 300) % 420
                target = 285 if c < 240 else 155           # 4 min on / 3 min easy
            grade = (ctl.current_grade() if ctl else None) or 0
            if grade:                                      # the rider feels the trainer's grade
                grade = ctl.trainer_grade()
            erg = ctl and ctl.enabled and ctl.state == "on" and ctl.mode == "erg"
            if erg:
                target = ctl.power_w                       # ERG: the trainer holds the power
            else:
                target = max(60, target + 12 * grade)     # a climb makes the rider push harder
            p = max(0.0, random.gauss(target, 5 if erg else 14))
            cad = random.gauss((93 if target > 250 else 86) - 1.5 * max(grade, 0), 2)
            live.update({"power_w": p, "cadence_rpm": cad, "speed_kmh": demo_speed(p, grade)})
            t += 0.25
            await asyncio.sleep(0.25)                      # trainers send ~4 readings a second
    finally:
        if ctl:
            ctl.detach()


def demo_speed(power_w, grade_pct, mass_kg=85.0):
    """Road speed (km/h) for a power on a grade: air drag + rolling resistance + climbing.
    Solves 0.32 v^3 + m g (crr + grade) v = P for v (m/s) by bisection."""
    if power_w <= 0 and grade_pct >= 0:
        return 0.0
    k = mass_kg * 9.81 * (0.004 + grade_pct / 100)
    lo, hi = 0.0, 40.0
    for _ in range(40):
        v = (lo + hi) / 2
        if 0.32 * v ** 3 + k * v < power_w:
            lo = v
        else:
            hi = v
    return 3.6 * lo


async def demo_hr(live: Live, devices: Devices):
    dev = _demo_device(devices.choice["hr"], DEMO_FOUND[1])
    live.set_hr_status(state="searching", device=dev["name"])
    await asyncio.sleep(4)
    devices.remember("hr", dev["address"], dev["name"])
    live.set_hr_status(state="connected", device=dev["name"])
    hr = 92.0
    while True:                                            # simulated watch broadcast
        p = live._get("power_w", 3) or 0
        hr += ((62 + 0.42 * p) - hr) * 0.035 + random.gauss(0, 0.4)
        live.update_hr(hr)
        await asyncio.sleep(1)
