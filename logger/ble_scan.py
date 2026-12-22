"""Finding Bluetooth devices: the --scan list, the trainer and heart-rate search, and the dump of
everything a trainer offers (gatt_dump.json)."""
import json
import os
from datetime import datetime, timezone

try:
    from bleak import BleakScanner
except ImportError:                       # --demo works without bleak
    BleakScanner = None

from ble_uuids import HR_SVC, TACX_FEC_SVC, u16, uuid_name
from decoders import decode_supported_range


async def scan(timeout: float):
    print(f"Scanning {timeout:.0f}s ...")
    found = await BleakScanner.discover(timeout=timeout, return_adv=True)
    rows = sorted(found.values(), key=lambda t: t[1].rssi or -999, reverse=True)
    for dev, adv in rows:
        svcs = ", ".join(uuid_name(s) if uuid_name(s) != "Unknown/Proprietary" else s
                         for s in adv.service_uuids) or "-"
        print(f"{dev.address:40s} RSSI {adv.rssi:>4}  {dev.name or adv.local_name or '?':20s} {svcs}")
    print("\nHeart-rate devices list 'Heart Rate Service'. On a Garmin watch turn on "
          "Broadcast Heart Rate first (see README).")


TRAINER_HINTS = ("think", "x2", "x2max", "x2-max", "tacx")
TRAINER_NAMES = ("think", "x2max", "x2 max", "x2-max", "tacx")   # names that are surely a trainer
TRAINER_SVCS = {u16(0x1826), u16(0x1818), TACX_FEC_SVC}   # FTMS, Cycling Power, Tacx FE-C
HR_HINTS = ("forerunner", "garmin", "fr165", "fr 165")


def adv_name(dev, adv) -> str:
    return dev.name or adv.local_name or ""


def device_kind(name, service_uuids) -> str:
    """'trainer', 'hr' or 'other', from what a device advertises (for the device panel)."""
    nm = (name or "").lower()
    svcs = {s.lower() for s in service_uuids}
    if svcs & TRAINER_SVCS or any(h in nm for h in TRAINER_NAMES):
        return "trainer"
    if HR_SVC in svcs or any(h in nm for h in HR_HINTS):
        return "hr"
    return "other"


async def find_trainer(name_hint, timeout):
    """No device picked yet: the first ThinkRider / X2 / Tacx name, else any FTMS trainer."""
    hints = [name_hint.lower()] if name_hint else list(TRAINER_HINTS)
    ftms = u16(0x1826)
    found = await BleakScanner.discover(timeout=timeout, return_adv=True)
    candidates = []
    for dev, adv in found.values():
        nm = adv_name(dev, adv).lower()
        if any(h in nm for h in hints):
            candidates.append((0, dev, adv))
        elif not name_hint and ftms in [s.lower() for s in adv.service_uuids]:
            candidates.append((1, dev, adv))
    if not candidates:
        return None
    candidates.sort(key=lambda c: (c[0], -(c[2].rssi or -999)))
    return candidates[0][1]


async def find_hr(name_hint, timeout, exclude):
    """No heart-rate device picked yet: any device broadcasting heart rate
    (Garmin watch, chest strap ...), Garmin / Forerunner names first."""
    found = await BleakScanner.discover(timeout=timeout, return_adv=True)
    candidates = []
    for dev, adv in found.values():
        if exclude and dev.address == exclude:
            continue
        nm = adv_name(dev, adv).lower()
        has_hr = HR_SVC in [x.lower() for x in adv.service_uuids]
        if name_hint:
            if name_hint.lower() in nm:
                candidates.append((0, dev, adv))
        elif has_hr:
            candidates.append((0 if any(h in nm for h in HR_HINTS) else 1, dev, adv))
    if not candidates:
        return None
    candidates.sort(key=lambda c: (c[0], -(c[2].rssi or -999)))
    return candidates[0][1]


async def find_chosen(choice, timeout, exclude=None):
    """The device picked on the dashboard: by address, or by its exact name
    (macOS can give a device a new address id after a Bluetooth reset).
    Returns as soon as it is seen."""
    addr = (choice.get("address") or "").lower()
    name = choice.get("name")

    def match(dev, adv):
        if exclude and dev.address == exclude:
            return False
        return dev.address.lower() == addr or bool(name) and adv_name(dev, adv) == name
    return await BleakScanner.find_device_by_filter(match, timeout=timeout)

# Scanning and connecting are serialized: several BLE stacks (BlueZ, WinRT)
# refuse a scan while another scan or connection attempt is running.
BLE_LOCK = None                      # asyncio.Lock, created inside the event loop


# --------------------------------------------------------------------------
# GATT dump (first connection only)
# --------------------------------------------------------------------------
async def dump_gatt(client, dev, out_dir):
    gatt = {"device_name": dev.name, "address": dev.address,
            "captured_utc": datetime.now(timezone.utc).isoformat(), "services": []}
    for svc in client.services:
        s = {"uuid": svc.uuid, "name": uuid_name(svc.uuid), "characteristics": []}
        for ch in svc.characteristics:
            c = {"uuid": ch.uuid, "name": uuid_name(ch.uuid), "handle": ch.handle,
                 "properties": ch.properties, "descriptors": []}
            if "read" in ch.properties:
                try:
                    v = await client.read_gatt_char(ch)
                    c["value_hex"] = v.hex()
                    try:
                        txt = v.decode("utf-8")
                        if txt.isprintable():
                            c["value_text"] = txt
                    except UnicodeDecodeError:
                        pass
                except Exception as e:
                    c["read_error"] = str(e)
                    v = None
                try:
                    if v is None:
                        pass
                    elif ch.uuid == u16(0x2AD6):
                        c["decoded"] = decode_supported_range(v, 0.1)
                    elif ch.uuid == u16(0x2AD8):
                        c["decoded"] = decode_supported_range(v, 1)
                    elif ch.uuid == u16(0x2AD4):
                        c["decoded"] = decode_supported_range(v, 0.01, signed=False)
                    elif ch.uuid == u16(0x2AD5):
                        c["decoded"] = decode_supported_range(v, 0.1)
                    elif ch.uuid == u16(0x2A19):
                        c["decoded"] = {"battery_pct": v[0]}
                except Exception as e:
                    c["decode_error"] = str(e)
            for d in ch.descriptors:
                dd = {"uuid": d.uuid, "handle": d.handle}
                try:
                    dd["value_hex"] = (await client.read_gatt_descriptor(d.handle)).hex()
                except Exception as e:
                    dd["read_error"] = str(e)
                c["descriptors"].append(dd)
            s["characteristics"].append(c)
        gatt["services"].append(s)
    with open(os.path.join(out_dir, "gatt_dump.json"), "w") as f:
        json.dump(gatt, f, indent=2)
    print("\nServices found:")
    for s in gatt["services"]:
        print(f"  {s['name']:40s} {s['uuid']}")
        for c in s["characteristics"]:
            extra = f" = {c.get('value_text') or c.get('value_hex', '')}" if "value_hex" in c else ""
            print(f"     - {c['name']:34s} {c['uuid'][:8]} {','.join(c['properties'])}{extra}")
