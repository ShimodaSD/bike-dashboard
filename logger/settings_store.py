"""Settings the logger keeps in config/ for the engine tab, so they outlive the browser's own storage
and are the same in every browser: climb feel, FTP test results, your times on the
routes, the loaded workout, the last devices.
The engine tab reads them when it starts and sends each change. --demo keeps them in memory only."""
import json
import math
import os

MAX_WORKOUT = 200_000               # bytes: a long workout is ~30 KB
MAX_SEGS = 2000
MAX_CLIMBS, MAX_RUNS, SPLITS = 60, 10, 101       # as in engine/climb-times.ts
SEG_NUMBERS = ("lo", "hi", "cad", "hr", "spd", "grade")
SEG_TEXT = ("name", "note")


def _num(v, lo, hi):
    if v is None:
        return None
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or not lo <= v <= hi:
        raise ValueError("bad number")
    return v


def clean_workout(wo):
    """The workout with only the known fields, or ValueError if it isn't one."""
    if wo is None:
        return None
    if not isinstance(wo, dict) or not isinstance(wo.get("segs"), list) or not 0 < len(wo["segs"]) <= MAX_SEGS:
        raise ValueError("not a workout")
    segs = []
    for s in wo["segs"]:
        if not isinstance(s, dict):
            raise ValueError("bad step")
        seg = {"dur": _num(s.get("dur"), 0, 86_400) or 0, "unit": "w" if s.get("unit") == "w" else "ftp"}
        for k in SEG_NUMBERS:
            seg[k] = _num(s.get(k), -100, 5000)
        for k in SEG_TEXT:
            if isinstance(s.get(k), str):
                seg[k] = s[k][:200]
        segs.append(seg)
    name = wo.get("name") if isinstance(wo.get("name"), str) else "Workout"
    return {"name": name[:200], "segs": segs, "total": sum(s["dur"] for s in segs)}


def clean_results(v):
    if not isinstance(v, list):
        raise ValueError("not FTP test results")
    return [r for r in v if isinstance(r, dict) and isinstance(r.get("ftp"), (int, float)) and r.get("id")]


def clean_climbs(v):
    """Your times on the routes (dashboard/src/engine/climb-times.ts): entries that aren't one are left out."""
    if not isinstance(v, list):
        raise ValueError("not climb times")
    out = []
    for c in v[:MAX_CLIMBS]:
        try:
            runs = [{"key": str(r["key"])[:80], "date": str(r["date"])[:40], "secs": _num(r["secs"], 1, 1e6)} for r in c["runs"]]
            splits = [_num(s, 0, 1e6) for s in c["splits"]]
            if not runs or len(splits) != SPLITS or None in splits or any(r["secs"] is None for r in runs):
                continue
            out.append({"id": str(c["id"])[:80], "name": str(c["name"])[:200], "total": _num(c["total"], 1, 1e7),
                        "runs": runs[:MAX_RUNS], "splits": splits})
        except (KeyError, TypeError, ValueError):
            continue
    return out


def clean_dict(v):
    if not isinstance(v, dict):
        raise ValueError("not settings")
    return v


# setting -> (file, value when there is no file, check, the value inside the file's JSON)
KEYS = {
    "sim": ("trainer.json", {}, clean_dict, None),               # climb feel
    "ftpTests": ("ftp_tests.json", [], clean_results, "results"),
    "climbs": ("climb_times.json", [], clean_climbs, "climbs"),
    "workout": ("workout.json", None, clean_workout, None),
    "devices": ("devices.json", {}, clean_dict, None),
}


class Settings:
    def __init__(self, folder, demo=False):
        self.folder, self.demo = folder, demo
        self.values = {k: default if demo else self._load(k) for k, (_, default, _, _) in KEYS.items()}

    def _load(self, key):
        name, default, check, inner = KEYS[key]
        try:
            with open(os.path.join(self.folder, name)) as fh:
                data = json.load(fh)
            return check(data[inner] if inner else data)
        except (OSError, ValueError, KeyError, TypeError):
            return default

    def save(self, key, value):
        """Keep one setting (a workout of None removes it). ValueError if it isn't valid."""
        if key not in KEYS:
            raise ValueError("unknown setting")
        name, _, check, inner = KEYS[key]
        value = check(value)
        self.values = {**self.values, key: value}
        if self.demo:
            return
        path = os.path.join(self.folder, name)
        try:
            if value is None:
                if os.path.exists(path):
                    os.remove(path)
                return
            os.makedirs(self.folder, exist_ok=True)
            with open(path + ".tmp", "w") as fh:
                json.dump({inner: value} if inner else value, fh, indent=2)
            os.replace(path + ".tmp", path)
        except OSError as e:
            print(f"Could not save {path}: {e}")
