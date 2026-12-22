"""Decoders for the Bluetooth packets of trainers and heart-rate devices (FTMS, Cycling Power, CSC,
Heart Rate; Tacx FE-C is in fec.py). dashboard/src/web/packets.ts ports them: change both together."""
import struct

import fec
from ble_uuids import u16


class Reader:
    def __init__(self, data: bytes):
        self.d = bytes(data)
        self.i = 0

    def _take(self, fmt: str, n: int):
        if self.i + n > len(self.d):
            raise ValueError("packet too short")
        v = struct.unpack_from("<" + fmt, self.d, self.i)[0]
        self.i += n
        return v

    def u8(self):  return self._take("B", 1)
    def s8(self):  return self._take("b", 1)
    def u16(self): return self._take("H", 2)
    def s16(self): return self._take("h", 2)
    def u32(self): return self._take("I", 4)

    def u24(self):
        if self.i + 3 > len(self.d):
            raise ValueError("packet too short")
        v = int.from_bytes(self.d[self.i:self.i + 3], "little")
        self.i += 3
        return v


def decode_indoor_bike_data(data: bytes) -> dict:
    r = Reader(data)
    f = r.u16()
    out = {}
    if not f & 0x0001:            # bit0 = "More Data"; 0 means speed present
        out["speed_kmh"] = r.u16() / 100
    if f & 0x0002: out["avg_speed_kmh"] = r.u16() / 100
    if f & 0x0004: out["cadence_rpm"] = r.u16() / 2
    if f & 0x0008: out["avg_cadence_rpm"] = r.u16() / 2
    if f & 0x0010: out["total_distance_m"] = r.u24()
    if f & 0x0020: out["resistance_level"] = r.s16()
    if f & 0x0040: out["power_w"] = r.s16()
    if f & 0x0080: out["avg_power_w"] = r.s16()
    if f & 0x0100:
        out["total_energy_kcal"] = r.u16()
        out["energy_per_hour_kcal"] = r.u16()
        out["energy_per_min_kcal"] = r.u8()
    if f & 0x0200: out["heart_rate_bpm"] = r.u8()
    if f & 0x0400: out["met"] = r.u8() / 10
    if f & 0x0800: out["elapsed_time_s"] = r.u16()
    if f & 0x1000: out["remaining_time_s"] = r.u16()
    return out


class CadenceCalc:
    """Derive rpm from cumulative revolutions + event time."""

    def __init__(self, time_res: float, rev_max: int):
        self.prev = None
        self.res = time_res
        self.rev_max = rev_max

    def update(self, revs: int, evt: int):
        rpm = None
        if self.prev:
            pr, pe = self.prev
            dr = (revs - pr) % self.rev_max
            de = (evt - pe) % 65536
            if de > 0:                # de == 0: no new event, keep previous value upstream
                rpm = dr / (de / self.res) * 60
        self.prev = (revs, evt)
        return rpm


cps_crank = CadenceCalc(1024, 65536)
cps_wheel = CadenceCalc(2048, 2 ** 32)
csc_crank = CadenceCalc(1024, 65536)
csc_wheel = CadenceCalc(1024, 2 ** 32)


def decode_cycling_power(data: bytes) -> dict:
    r = Reader(data)
    f = r.u16()
    out = {"power_w": r.s16()}
    if f & 0x0001: out["pedal_balance_pct"] = r.u8() / 2
    if f & 0x0004: out["accumulated_torque_nm"] = r.u16() / 32
    if f & 0x0010:
        revs, evt = r.u32(), r.u16()
        out["wheel_revs"] = revs
        out["wheel_event_time"] = evt
        rpm = cps_wheel.update(revs, evt)
        if rpm is not None:
            out["wheel_rpm"] = round(rpm, 1)
    if f & 0x0020:
        revs, evt = r.u16(), r.u16()
        out["crank_revs"] = revs
        out["crank_event_time"] = evt
        rpm = cps_crank.update(revs, evt)
        if rpm is not None:
            out["cadence_rpm"] = round(rpm, 1)
    if f & 0x0040:
        out["max_force_n"] = r.s16()
        out["min_force_n"] = r.s16()
    if f & 0x0080:
        out["max_torque_nm"] = r.s16() / 32
        out["min_torque_nm"] = r.s16() / 32
    if f & 0x0100:
        v = r.u24()
        out["max_angle_deg"] = v & 0xFFF
        out["min_angle_deg"] = v >> 12
    if f & 0x0200: out["top_dead_spot_deg"] = r.u16()
    if f & 0x0400: out["bottom_dead_spot_deg"] = r.u16()
    if f & 0x0800: out["accumulated_energy_kj"] = r.u16()
    return out


def decode_csc(data: bytes) -> dict:
    r = Reader(data)
    f = r.u8()
    out = {}
    if f & 0x01:
        revs, evt = r.u32(), r.u16()
        out["wheel_revs"] = revs
        out["wheel_event_time"] = evt
        rpm = csc_wheel.update(revs, evt)
        if rpm is not None:
            out["wheel_rpm"] = round(rpm, 1)
    if f & 0x02:
        revs, evt = r.u16(), r.u16()
        out["crank_revs"] = revs
        out["crank_event_time"] = evt
        rpm = csc_crank.update(revs, evt)
        if rpm is not None:
            out["cadence_rpm"] = round(rpm, 1)
    return out


def decode_hr(data: bytes) -> dict:
    r = Reader(data)
    f = r.u8()
    return {"heart_rate_bpm": r.u16() if f & 1 else r.u8()}


FTMS_STATUS = {
    0x01: "reset", 0x02: "stopped/paused by user", 0x03: "stopped by safety key",
    0x04: "started/resumed by user", 0x05: "target speed changed",
    0x06: "target incline changed", 0x07: "target resistance changed",
    0x08: "target power changed", 0x12: "indoor bike simulation params changed",
    0x13: "wheel circumference changed", 0x14: "spin down status",
    0xFF: "control permission lost",
}


def decode_ftms_status(data: bytes) -> dict:
    out = {"status_opcode": data[0], "status": FTMS_STATUS.get(data[0], "unknown")}
    p = data[1:]
    if data[0] == 0x07 and len(p) >= 1:
        out["target_resistance"] = p[0] / 10
    elif data[0] == 0x08 and len(p) >= 2:
        out["target_power_w"] = struct.unpack_from("<h", p)[0]
    elif data[0] == 0x12 and len(p) >= 6:
        wind, grade = struct.unpack_from("<hh", p)
        out["wind_speed_ms"] = wind / 1000
        out["grade_pct"] = grade / 100
        out["crr"] = p[4] / 10000
        out["cw_kg_m"] = p[5] / 100
    return out


def decode_training_status(data: bytes) -> dict:
    return {"training_status": data[1] if len(data) > 1 else None}


def decode_supported_range(data: bytes, scale: float, signed=True) -> dict:
    fmt = "<hhH" if signed else "<HHH"
    lo, hi, step = struct.unpack_from(fmt, data)
    return {"min": lo * scale, "max": hi * scale, "step": step * scale}


DECODERS = {
    u16(0x2AD2): decode_indoor_bike_data,
    u16(0x2A63): decode_cycling_power,
    u16(0x2A5B): decode_csc,
    u16(0x2A37): decode_hr,
    u16(0x2ADA): decode_ftms_status,
    u16(0x2AD3): decode_training_status,
    fec.FEC_NOTIFY: fec.decode,
}

DECODED_FIELDS = [
    "timestamp_utc", "elapsed_s", "source",
    "speed_kmh", "avg_speed_kmh", "cadence_rpm", "avg_cadence_rpm",
    "power_w", "avg_power_w", "total_distance_m", "resistance_level",
    "heart_rate_bpm", "total_energy_kcal", "energy_per_hour_kcal",
    "energy_per_min_kcal", "met", "elapsed_time_s", "remaining_time_s",
    "pedal_balance_pct", "accumulated_torque_nm", "accumulated_energy_kj",
    "wheel_revs", "wheel_event_time", "wheel_rpm",
    "crank_revs", "crank_event_time",
    "max_force_n", "min_force_n", "max_torque_nm", "min_torque_nm",
    "max_angle_deg", "min_angle_deg", "top_dead_spot_deg", "bottom_dead_spot_deg",
    "status_opcode", "status", "target_resistance", "target_power_w",
    "wind_speed_ms", "grade_pct", "crr", "cw_kg_m", "training_status",
]
