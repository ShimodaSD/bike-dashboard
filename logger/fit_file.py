"""The .FIT activity file (upload to Garmin Connect / Strava / TrainingPeaks). Minimal
dependency-free encoder: file_id, events, 1 Hz records, laps, session and activity messages.
Sport = cycling / indoor cycling. dashboard/src/web/fit.ts ports it: change both together."""
import csv
import glob
import os
import struct
from datetime import datetime

FIT_EPOCH = 631065600            # 1989-12-31T00:00:00Z in Unix seconds
_FIT_CRC = [0x0000, 0xCC01, 0xD801, 0x1400, 0xF001, 0x3C00, 0x2800, 0xE401,
            0xA001, 0x6C00, 0x7800, 0xB401, 0x5000, 0x9C01, 0x8801, 0x4400]

# base type id -> (struct code, invalid value)
_FIT_T = {0x00: ("B", 0xFF), 0x02: ("B", 0xFF), 0x84: ("H", 0xFFFF),
          0x86: ("I", 0xFFFFFFFF), 0x8C: ("I", 0)}
ENUM, U8, U16, U32, U32Z = 0x00, 0x02, 0x84, 0x86, 0x8C


def fit_crc(data: bytes, crc: int = 0) -> int:
    for b in data:
        for nib in (b & 0xF, b >> 4):
            tmp = _FIT_CRC[crc & 0xF]
            crc = ((crc >> 4) & 0x0FFF) ^ tmp ^ _FIT_CRC[nib]
    return crc


class FitWriter:
    def __init__(self):
        self.body = bytearray()
        self.defs = {}               # global msg num -> (local id, field list)

    def msg(self, gnum: int, fields):
        """fields: list of (field number, base type, value or None)."""
        layout = tuple((n, t) for n, t, _ in fields)
        if gnum not in self.defs or self.defs[gnum][1] != layout:
            local = self.defs[gnum][0] if gnum in self.defs else len(self.defs) % 16
            self.defs[gnum] = (local, layout)
            self.body += struct.pack("<BBBHB", 0x40 | local, 0, 0, gnum, len(fields))
            for n, t in layout:
                self.body += struct.pack("<BBB", n, struct.calcsize(_FIT_T[t][0]), t)
        self.body.append(self.defs[gnum][0])
        for _n, t, v in fields:
            code, invalid = _FIT_T[t]
            if v is None:
                v = invalid
            else:
                v = int(round(v))
                v = max(0, min(v, invalid - 1)) if t != U32Z else max(1, v)
            self.body += struct.pack("<" + code, v)

    def bytes(self) -> bytes:
        hdr = struct.pack("<BBHI4s", 14, 0x20, 2132, len(self.body), b".FIT")
        hdr += struct.pack("<H", fit_crc(hdr))
        data = hdr + bytes(self.body)
        return data + struct.pack("<H", fit_crc(data))


def _fit_ts(iso: str) -> int:
    return int(datetime.fromisoformat(iso).timestamp()) - FIT_EPOCH


def _num(v):
    if v in (None, ""):
        return None
    return float(v)


# Calories burned per kJ of work at the pedals. Gross efficiency measured in cyclists is ~19 %
# (Med Sci Sports Exerc 2013;45(9):1833-40: energy expenditure = work x 5.3), so
# 1 kJ of work costs 5.3 kJ = 1.27 kcal. Same factor as kcalOf() in dashboard/src/util/ride.ts.
KCAL_PER_KJ = 5.3 / 4.184


def _summary(rows):
    """Lap/session totals from 1 Hz samples."""
    pw = [r["power_w"] or 0 for r in rows]
    cad = [r["cadence_rpm"] for r in rows if r["cadence_rpm"]]
    hr = [r["heart_rate_bpm"] for r in rows if r["heart_rate_bpm"]]
    spd = [r["speed_kmh"] / 3.6 for r in rows if r["speed_kmh"] is not None]
    # NP: 4th-power mean of the 30 s rolling average, full 30 s windows only (as the dashboard does)
    roll = [sum(pw[i - 29:i + 1]) / 30 for i in range(29, len(pw))]
    np_ = (sum(x ** 4 for x in roll) / len(roll)) ** 0.25 if roll else None
    work_j = sum(max(p, 0) for p in pw)
    return {
        "avg_power": sum(pw) / len(pw), "max_power": max(pw), "np": np_,
        "avg_cad": sum(cad) / len(cad) if cad else None, "max_cad": max(cad) if cad else None,
        "avg_hr": sum(hr) / len(hr) if hr else None, "max_hr": max(hr) if hr else None,
        "avg_spd": sum(spd) / len(spd) if spd else None, "max_spd": max(spd) if spd else None,
        "work_j": work_j, "kcal": work_j / 1000 * KCAL_PER_KJ,
    }


def build_fit(history, laps, weight_kg=None) -> bytes:
    """history: 1 Hz samples (Live.history or rows of session_1hz.csv);
    laps: history indexes where each lap starts; weight_kg: the rider's weight, written as the
    user profile so W/kg can be worked out from the file later (None: left out)."""
    rows = []
    for s in history:
        rows.append({
            "ts": _fit_ts(s["timestamp_utc"]),
            "power_w": _num(s.get("power_w")), "cadence_rpm": _num(s.get("cadence_rpm")),
            "speed_kmh": _num(s.get("speed_kmh")), "heart_rate_bpm": _num(s.get("heart_rate_bpm")),
            "distance_m": _num(s.get("distance_m")) or 0,
        })
    if not rows:
        raise ValueError("no samples to write")
    SPORT, SUB = 2, 6                        # cycling, indoor_cycling
    f = FitWriter()
    start, end = rows[0]["ts"], rows[-1]["ts"]
    f.msg(0, [(0, ENUM, 4), (1, U16, 255), (2, U16, 0),       # activity, development
              (3, U32Z, start), (4, U32, start)])
    if weight_kg:
        f.msg(3, [(4, U16, weight_kg * 10)])                  # user_profile: weight, 0.1 kg
    ev = lambda ts, typ: f.msg(21, [(253, U32, ts), (0, ENUM, 0), (1, ENUM, typ), (4, U8, 0)])
    ev(start, 0)                                               # timer start
    for i, r in enumerate(rows):
        if i and r["ts"] - rows[i - 1]["ts"] > 2:             # paused or trainer dropped: timer stop / start
            ev(rows[i - 1]["ts"], 4)
            ev(r["ts"], 0)
        f.msg(20, [(253, U32, r["ts"]), (3, U8, r["heart_rate_bpm"]),
                   (4, U8, r["cadence_rpm"]), (5, U32, r["distance_m"] * 100),
                   (6, U16, None if r["speed_kmh"] is None else r["speed_kmh"] / 3.6 * 1000),
                   (7, U16, r["power_w"])])
    ev(end, 4)                                                 # timer stop_all

    bounds = sorted({b for b in laps if 0 < b < len(rows)} | {0}) + [len(rows)]
    for k in range(len(bounds) - 1):
        seg = rows[bounds[k]:bounds[k + 1]]
        s = _summary(seg)
        d0 = rows[bounds[k] - 1]["distance_m"] if bounds[k] else 0
        last = k == len(bounds) - 2
        f.msg(19, [(254, U16, k), (253, U32, seg[-1]["ts"]), (0, ENUM, 9), (1, ENUM, 1),
                   (2, U32, seg[0]["ts"]), (7, U32, (seg[-1]["ts"] - seg[0]["ts"] + 1) * 1000),
                   (8, U32, len(seg) * 1000), (9, U32, (seg[-1]["distance_m"] - d0) * 100),
                   (11, U16, s["kcal"]),
                   (13, U16, None if s["avg_spd"] is None else s["avg_spd"] * 1000),
                   (14, U16, None if s["max_spd"] is None else s["max_spd"] * 1000),
                   (15, U8, s["avg_hr"]), (16, U8, s["max_hr"]),
                   (17, U8, s["avg_cad"]), (18, U8, s["max_cad"]),
                   (19, U16, s["avg_power"]), (20, U16, s["max_power"]),
                   (24, ENUM, 7 if last else 0), (25, ENUM, SPORT), (39, ENUM, SUB),
                   (33, U16, s["np"]), (41, U32, s["work_j"])])

    s = _summary(rows)
    elapsed, timer = (end - start + 1), len(rows)
    f.msg(18, [(254, U16, 0), (253, U32, end), (0, ENUM, 8), (1, ENUM, 1),
               (2, U32, start), (5, ENUM, SPORT), (6, ENUM, SUB),
               (7, U32, elapsed * 1000), (8, U32, timer * 1000),
               (9, U32, rows[-1]["distance_m"] * 100), (11, U16, s["kcal"]),
               (14, U16, None if s["avg_spd"] is None else s["avg_spd"] * 1000),
               (15, U16, None if s["max_spd"] is None else s["max_spd"] * 1000),
               (16, U8, s["avg_hr"]), (17, U8, s["max_hr"]),
               (18, U8, s["avg_cad"]), (19, U8, s["max_cad"]),
               (20, U16, s["avg_power"]), (21, U16, s["max_power"]),
               (25, U16, 0), (26, U16, len(bounds) - 1), (28, ENUM, 0),
               (34, U16, s["np"]), (48, U32, s["work_j"])])
    local_off = int(datetime.now().astimezone().utcoffset().total_seconds())
    f.msg(34, [(253, U32, end), (0, U32, timer * 1000), (1, U16, 1), (2, ENUM, 0),
               (3, ENUM, 26), (4, ENUM, 1), (5, U32, end + local_off)])
    return f.bytes()


def write_fit(path, history, laps, weight_kg=None) -> bool:
    try:
        data = build_fit(history, laps, weight_kg)
    except ValueError:
        return False
    with open(path, "wb") as fh:
        fh.write(data)
    return True


def fit_from_csv(folder):
    """Rebuild a .fit from every saved session_1hz*.csv (e.g. after a crash):
    session_1hz.csv -> ride.fit, session_1hz_2.csv -> ride_2.fit, ..."""
    csvs = sorted(glob.glob(os.path.join(folder, "session_1hz*.csv")))
    if not csvs:
        print(f"No session_1hz*.csv in {folder}")
    for path in csvs:
        with open(path, newline="") as fh:
            hist = list(csv.DictReader(fh))
        laps, prev = [], None
        for i, s in enumerate(hist):
            if s.get("lap") != prev:
                laps.append(i)
                prev = s.get("lap")
        kg = next((_num(s.get("weight_kg")) for s in reversed(hist) if s.get("weight_kg")), None)
        name = os.path.basename(path)
        out = os.path.join(folder, "ride" + name[len("session_1hz"):-len(".csv")] + ".fit")
        if write_fit(out, hist, laps, kg):
            print(f"Wrote {out} ({len(hist)} s) - upload it to Strava or Garmin Connect")
        else:
            print(f"{name} has no samples")
