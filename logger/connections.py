"""Bluetooth connections with auto-reconnect: one task for the trainer, one for the heart-rate device."""
import asyncio
import time
from datetime import datetime, timezone

try:
    from bleak import BleakClient
except ImportError:                       # --demo works without bleak
    BleakClient = None

import ble_scan
from ble_scan import dump_gatt, find_chosen, find_hr, find_trainer
from ble_uuids import HR_SVC, u16, uuid_name
from decoders import DECODERS, cps_crank, cps_wheel, csc_crank, csc_wheel, decode_hr
from device_choice import Devices
from live_state import Live
from trainer_control import CONTROL_POINT


async def trainer_loop(args, live: Live, devices: Devices, raw_w, dec_w, t0):
    while True:
        client = None
        try:
            choice = devices.choice["trainer"]
            wanted = choice.get("name") if choice["mode"] == "device" else None
            live.set_status(state="searching", connected=False, device=wanted)
            print(f"Searching for {wanted or 'trainer'} ...")
            gone = asyncio.Event()
            async with ble_scan.BLE_LOCK:
                if choice["mode"] == "device":
                    dev = await find_chosen(choice, args.scan_time)
                else:
                    dev = await find_trainer(args.name, args.scan_time)
                if dev:
                    client = BleakClient(dev, disconnected_callback=lambda _c: gone.set())
                    await client.connect()
            if not dev:
                print("  not found - pedal to wake it, close other apps. Retrying ...")
                await asyncio.sleep(2)
                continue
            name = dev.name or choice.get("name") or dev.address
            live.trainer_address = dev.address
            devices.remember("trainer", dev.address, name)
            print(f"Connected to {name} [{dev.address}]")
            for calc in (cps_crank, cps_wheel, csc_crank, csc_wheel):
                calc.prev = None         # stale counters would give a fake rpm spike
            if not live.gatt_dumped:
                await dump_gatt(client, dev, args.out)
                live.gatt_dumped = True

            def make_handler(svc_uuid, ch):
                cname = uuid_name(ch.uuid)
                decoder = DECODERS.get(ch.uuid)

                def handler(_sender, data: bytearray):
                    ts = datetime.now(timezone.utc).isoformat()
                    el = round(time.monotonic() - t0, 3)
                    raw_w.writerow([ts, el, svc_uuid, ch.uuid, cname, ch.handle,
                                    len(data), data.hex()])
                    live.packets += 1
                    if live.control and data:
                        if ch.uuid.lower() == CONTROL_POINT:
                            live.control.on_indication(bytes(data))
                        elif ch.uuid.lower() == u16(0x2ADA):
                            live.control.on_status(data[0])
                    if decoder:
                        try:
                            row = decoder(bytes(data))
                            live.update(row)
                            row.update(timestamp_utc=ts, elapsed_s=el, source=cname)
                            dec_w.writerow(row)
                        except Exception as e:
                            print(f"[decode error {cname}: {e} data={data.hex()}]")
                return handler

            n = 0
            for svc in client.services:
                for ch in svc.characteristics:
                    if "notify" in ch.properties or "indicate" in ch.properties:
                        try:
                            await client.start_notify(ch, make_handler(svc.uuid, ch))
                            n += 1
                        except Exception as e:
                            print(f"  subscribe failed {uuid_name(ch.uuid)}: {e}")
            print(f"Subscribed to {n} characteristics. Riding data is live.")
            live.set_status(state="connected", connected=True, device=name)
            if live.control:
                await live.control.attach(client)
            await gone.wait()
            print("Trainer disconnected - reconnecting ...")
        except asyncio.CancelledError:
            print("Trainer disconnected from the dashboard")
            raise
        except Exception as e:
            print(f"Bluetooth error: {e} - retrying ...")
        finally:
            if live.control:
                live.control.detach()
            if client is not None:
                try:
                    await client.disconnect()
                except Exception:
                    pass
        live.set_status(state="reconnecting", connected=False)
        await asyncio.sleep(3)


async def hr_loop(args, live: Live, devices: Devices, raw_w, dec_w, t0):
    """Second BLE connection to a heart-rate broadcaster (e.g. Garmin Forerunner
    with Broadcast Heart Rate on). Independent of the trainer, own reconnect."""
    hr_char = u16(0x2A37)
    told = False
    while True:
        client = None
        try:
            choice = devices.choice["hr"]
            live.set_hr_status(state="searching",
                               device=choice.get("name") if choice["mode"] == "device" else None)
            if not told:
                print("Looking for a heart-rate broadcast (watch: turn on Broadcast Heart Rate) ...")
                told = True
            gone = asyncio.Event()
            async with ble_scan.BLE_LOCK:
                if choice["mode"] == "device":
                    dev = await find_chosen(choice, args.scan_time, live.trainer_address)
                else:
                    dev = await find_hr(args.hr_name, args.scan_time, live.trainer_address)
                if dev:
                    client = BleakClient(dev, disconnected_callback=lambda _c: gone.set())
                    await client.connect()
            if not dev:
                await asyncio.sleep(5)
                continue
            name = dev.name or choice.get("name") or dev.address
            devices.remember("hr", dev.address, name)

            def handler(_sender, data: bytearray):
                ts = datetime.now(timezone.utc).isoformat()
                el = round(time.monotonic() - t0, 3)
                raw_w.writerow([ts, el, HR_SVC, hr_char, f"Heart Rate Measurement ({name})",
                                "", len(data), data.hex()])
                try:
                    row = decode_hr(bytes(data))
                except Exception as e:
                    print(f"[decode error HR: {e} data={data.hex()}]")
                    return
                live.update_hr(row["heart_rate_bpm"])
                row.update(timestamp_utc=ts, elapsed_s=el, source=f"HR device ({name})")
                dec_w.writerow(row)

            await client.start_notify(hr_char, handler)
            print(f"Heart rate from {name} [{dev.address}]")
            live.set_hr_status(state="connected", device=name)
            await gone.wait()
            print(f"Heart-rate device {name} lost - reconnecting ...")
        except asyncio.CancelledError:
            raise
        except Exception as e:
            print(f"Heart-rate device error: {e} - retrying ...")
        finally:
            if client is not None:
                try:
                    await client.disconnect()
                except Exception:
                    pass
        live.set_hr_status(state="reconnecting")
        await asyncio.sleep(3)
