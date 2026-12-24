"""A stand-in for the engine tab: joins the hub, answers its commands and records seconds."""
import json
from datetime import datetime, timedelta, timezone

from hub import Client, Hub
from ride_files import RideFiles
from settings_store import Settings

RUN = "x2max_20260301_090000"
T0 = datetime(2026, 3, 1, 9, 0, 0, tzinfo=timezone.utc)
FIT = b"\x0e\x20\x54\x08\x00\x00\x00\x00.FIT\x00\x00"


def new_hub(tmp_path, run=RUN, **kw):
    out = tmp_path / "rides" / run
    out.mkdir(parents=True, exist_ok=True)
    return Hub(RideFiles(str(out)), Settings(str(tmp_path / "config")), **kw)


def events(client):
    """[(name, data), ...] waiting in a tab's stream."""
    out = []
    while not client.queue.empty():
        head, data = client.queue.get_nowait().decode().split("\n", 1)
        out.append((head[len("event: "):], json.loads(data[len("data: "):])))
    return out


def sample(t, power=200, start=T0):
    return {"t": t, "timestamp_utc": (start + timedelta(seconds=t)).isoformat(timespec="seconds"), "lap": 1,
            "power_w": power, "cadence_rpm": 90, "speed_kmh": 30.0, "heart_rate_bpm": None,
            "distance_m": round(8.3 * (t + 1), 1), "energy_kj": 0.2 * (t + 1), "grade_pct": None}


class Engine:
    def __init__(self, hub, cid="tab1", run=RUN):
        self.hub, self.client = hub, Client(cid, can_run=True)
        hub.join(self.client)
        self.history, self.laps, self.start = [], [0], T0
        self.status = {"state": "connected", "connected": True, "device": "X2Max",
                       "hr": {"state": "off", "device": None}, "ftp": {"test": None, "results": []}, "workout": None,
                       "ride": {"state": "ready", "n": 0, "fit": None, "dir": run, "paused": False}}

    def seed(self):
        return next(d["seed"] for n, d in events(self.client) if n == "engine" and "seed" in d)

    def ride(self, **kw):
        self.status = {**self.status, "ride": {**self.status["ride"], **kw}}
        self.hub.push([["status", self.status]])

    def set(self, **kw):
        self.status = {**self.status, **kw}
        self.hub.push([["status", self.status]])

    def start_ride(self, **kw):
        self.history, self.laps = [], [0]
        self.ride(state="recording", n=self.status["ride"]["n"] + 1, fit=None, **kw)
        self.whole_ride()

    def whole_ride(self):
        self.hub.push([["init", {"history": self.history, "laps": self.laps, "status": self.status}]])

    def seconds(self, n, power=200, push=True):
        for _ in range(n):
            s = sample(len(self.history), power, self.start)
            self.history.append(s)
            if push:
                self.hub.push([["sample", s]])
