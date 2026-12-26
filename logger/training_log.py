"""Training log: one summary per ride recorded on this computer, read from rides/*/session_1hz*.csv,
for the fitness / fatigue / form chart, the efficiency trend and the power curve on the Past rides page.

The ride folders stay the only source of truth. Each CSV is read once and its summary kept in
config/training_log.json; it is read again only if the file changed (size or modified time).
Training load (TSS) is worked out in the dashboard, from the FTP saved with the ride (ftp_w) or,
for older rides, from the FTP test history or an FTP the rider picks.

    GET /log               {"rides": [...newest first]}
    GET /log/ride.csv?id=  one ride's 1 Hz CSV, for the Ride review
    GET /log/workout.json?id=  the workout a ride followed (saved at Start), for the Stats page
    GET /log/garmin        Garmin cycling activities that aren't one of these rides
"""
import csv
import glob
import json
import os
import threading
from datetime import datetime

MIN_S = 300                  # shorter rides (a test Start / Finish) are left out
BEST_S = (5, 60, 300, 1200, 3600)
DEMO_MARK = "DEMO"           # an empty file the logger writes in a --demo ride folder
VERSION = 2                  # bump to read every ride again after the summary changes


def _f(v):
    try:
        return None if v in (None, "") else float(v)
    except ValueError:
        return None


def workout_path(csv_path):
    """Where a ride's workout is kept: session_1hz.csv -> workout.json, session_1hz_2.csv -> workout_2.json."""
    folder, name = os.path.split(csv_path)
    return os.path.join(folder, "workout" + name[len("session_1hz"):-len(".csv")] + ".json")


def workout_name(csv_path):
    """The name of the workout a ride followed, or None."""
    try:
        with open(workout_path(csv_path)) as fh:
            wo = json.load(fh)
        return wo.get("name") or "Workout" if isinstance(wo, dict) else None
    except (OSError, ValueError):
        return None


def best_powers(pw, secs=BEST_S):
    """The highest average power over each window (W), None when the ride is shorter."""
    out, acc = {}, [0.0]
    for p in pw:
        acc.append(acc[-1] + p)
    for s in secs:
        if len(pw) >= s:
            out[str(s)] = round(max(acc[i + s] - acc[i] for i in range(len(pw) - s + 1)) / s)
    return out


def normalized_power(pw):
    """4th-power mean of the 30 s rolling average, full windows only: the same rule as the .FIT
    (dashboard/src/engine/fit.ts) and the dashboard's stats()."""
    roll = [sum(pw[i - 29:i + 1]) / 30 for i in range(29, len(pw))]
    return (sum(x ** 4 for x in roll) / len(roll)) ** 0.25 if roll else None


def summarize(path):
    """The summary of one session_1hz*.csv, or None when it is too short to count."""
    with open(path, newline="") as fh:
        rows = list(csv.DictReader(fh))
    if len(rows) < MIN_S:
        return None
    pw = [max(_f(r.get("power_w")) or 0, 0) for r in rows]
    hr = [h for h in (_f(r.get("heart_rate_bpm")) for r in rows) if h]
    moving = sum(1 for r, p in zip(rows, pw) if p > 0 or (_f(r.get("cadence_rpm")) or 0) > 0)
    last = lambda col: next((v for v in (_f(r.get(col)) for r in reversed(rows)) if v), None)
    np_ = normalized_power(pw)
    has_power = any(pw)
    return {
        "start": rows[0].get("timestamp_utc"),
        "secs": len(rows),
        "moving": moving,
        "km": round((last("distance_m") or 0) / 1000, 2),
        "kj": round(sum(pw) / 1000),
        "avg_w": round(sum(pw) / len(pw)) if has_power else None,
        "np_w": round(np_, 1) if np_ and has_power else None,
        "max_w": round(max(pw)) if has_power else None,
        "avg_hr": round(sum(hr) / len(hr)) if hr else None,
        "max_hr": round(max(hr)) if hr else None,
        "hr_secs": len(hr),                             # the efficiency trend skips rides where the strap dropped out
        "best": best_powers(pw) if has_power else {},
        "ftp_w": last("ftp_w"),
        "kg": last("weight_kg"),
    }


class TrainingLog:
    def __init__(self, rides_dir, cache_path, live=None):
        self.rides_dir, self.cache_path, self.live = rides_dir, cache_path, live
        self.lock = threading.Lock()
        self.cache = self._load()

    def _load(self):
        try:
            with open(self.cache_path) as fh:
                data = json.load(fh)
            return data["rides"] if data.get("version") == VERSION and isinstance(data.get("rides"), dict) else {}
        except (OSError, ValueError, KeyError, AttributeError):
            return {}

    def _save(self):
        os.makedirs(os.path.dirname(self.cache_path), exist_ok=True)
        tmp = self.cache_path + ".tmp"
        with open(tmp, "w") as fh:
            json.dump({"version": VERSION, "rides": self.cache}, fh)
        os.replace(tmp, self.cache_path)

    def _recording(self):
        """The CSV being written right now: not a finished ride yet."""
        lv = self.live
        return os.path.abspath(lv.sess_path) if lv is not None and lv.recording and lv.sess_path else None

    def rides(self):
        """Every finished ride on this computer, newest first."""
        with self.lock:
            now_writing, seen, changed = self._recording(), set(), False
            for path in glob.glob(os.path.join(self.rides_dir, "*", "session_1hz*.csv")):
                rid = os.path.relpath(path, self.rides_dir).replace(os.sep, "/")
                if os.path.abspath(path) == now_writing:
                    continue
                seen.add(rid)
                try:
                    st = os.stat(path)
                except OSError:
                    continue
                try:
                    wo_mtime = int(os.stat(workout_path(path)).st_mtime)
                except OSError:
                    wo_mtime = None
                stamp = [st.st_size, int(st.st_mtime), wo_mtime]
                hit = self.cache.get(rid)
                if hit and hit.get("stamp") == stamp:
                    continue
                try:
                    s = summarize(path)
                except (OSError, ValueError, csv.Error):
                    s = None
                demo = os.path.exists(os.path.join(os.path.dirname(path), DEMO_MARK))
                self.cache[rid] = {"stamp": stamp, "ride": s and {**s, "id": rid, "demo": demo, "workout": workout_name(path)}}
                changed = True
            for rid in set(self.cache) - seen:             # folder deleted
                del self.cache[rid]
                changed = True
            if changed:
                try:
                    self._save()
                except OSError:
                    pass                                   # a read-only config/: summaries stay in memory
            out = [c["ride"] for c in self.cache.values() if c.get("ride") and not c["ride"].get("demo")]
        return sorted(out, key=lambda r: r["start"] or "", reverse=True)

    def csv_path(self, rid):
        """The CSV for an id from rides(), or None if it isn't one (no paths outside rides/)."""
        if not isinstance(rid, str) or rid.count("/") != 1 or ".." in rid or "\\" in rid:
            return None
        folder, name = rid.split("/")
        if not (name.startswith("session_1hz") and name.endswith(".csv")):
            return None
        path = os.path.join(self.rides_dir, folder, name)
        return path if os.path.isfile(path) else None


    def workout_file(self, rid):
        """The saved workout of a ride from rides(), or None."""
        src = self.csv_path(rid)
        path = src and workout_path(src)
        return path if path and os.path.isfile(path) else None


def garmin_only(garmin_rows, local_rides, same_ride):
    """Garmin cycling activities that aren't a ride from this computer (uploaded from here)."""
    starts = [r["start"] for r in local_rides if r.get("start")]
    return [g for g in garmin_rows if not any(same_ride(g, s) for s in starts)]


def mark_demo(folder):
    """--demo: mark the ride folder, so its rides stay out of the training log."""
    try:
        with open(os.path.join(folder, DEMO_MARK), "w") as fh:
            fh.write(f"Simulated rides (--demo), {datetime.now().isoformat(timespec='seconds')}\n")
    except OSError:
        pass
