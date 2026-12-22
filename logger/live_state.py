"""Live: the state shared between Bluetooth, the 1 Hz timeline and the dashboard (ride control,
samples, laps, status), and the ticker that takes one sample a second."""
import asyncio
import csv
import json
import os
import time
from datetime import datetime, timezone

import training_log
from fit_file import write_fit

SESSION_FIELDS = ["t", "timestamp_utc", "lap", "power_w", "cadence_rpm",
                  "speed_kmh", "heart_rate_bpm", "distance_m", "energy_kj", "grade_pct"]
CSV_FIELDS = SESSION_FIELDS + ["weight_kg", "ftp_w"]   # session_1hz.csv: + the rider's weight and FTP (blank if not set)


class Live:
    def __init__(self, out_dir):
        self.vals = {}                 # field -> (value, monotonic time)
        self.history = []              # 1 Hz samples
        self.laps = [0]                # history index where each lap starts
        self.clients = set()           # asyncio.Queue per dashboard tab
        self.status = {"state": "starting", "connected": False, "device": None,
                       "hr": {"state": "off", "device": None},
                       "ride": {"state": "ready", "n": 0, "fit": None, "paused": False, "kg": None, "ftp": None,
                                "dir": os.path.basename(os.path.abspath(out_dir))}}
        self.trainer_address = None
        self.distance_m = 0.0
        self.energy_kj = 0.0
        self.packets = 0
        self.out_dir = out_dir
        self.sess_f = self.sess_w = None
        self.ride_start = None
        self.port = 8000
        self.fit_path = None
        self.sess_path = None          # this ride's 1 Hz CSV (reopened by Resume)
        self.gatt_dumped = False
        self._live_pending = False     # a "live" push is already scheduled
        self.devices = None            # Devices: trainer / heart-rate choice (device panel)
        self.quit = None               # stops the logger (Stop button, closed launcher window)
        self.control = None            # TrainerControl / DemoControl: climb simulation, ERG
        self.ftp_tests = None          # FtpTests: guided FTP test and its saved results
        self.workout = None            # WorkoutStore: the loaded workout, shared by every browser
        self.coach = None              # Coach: optional Claude evaluation of a ride (coach.py)
        self.log = None                # TrainingLog: summaries of the rides in rides/ (training_log.py)
        self.token = None              # --phone: the key other devices need (None: this computer only)
        self.coach_busy = False        # an Ask Claude call is running
        self.coach_calls = []          # monotonic times of the Ask Claude calls in the last hour

    # -- ride control (Start / Finish buttons) ------------------------------
    @property
    def recording(self):
        return self.status["ride"]["state"] == "recording"

    def start_ride(self, kg=None, ftp=None, workout=True):
        """kg: the rider's weight from the dashboard, saved with the ride (CSV + .FIT).
        ftp: the dashboard's FTP, saved in the CSV so the training log knows the ride's load.
        workout: save the loaded workout with the ride (False for the FTP test, which has its own steps)."""
        if self.recording:
            return
        n = self.status["ride"]["n"] + 1
        self.history, self.laps = [], [0]
        self.distance_m = self.energy_kj = 0.0
        self.ride_start = datetime.now()
        self.fit_path = None
        name = "session_1hz.csv" if n == 1 else f"session_1hz_{n}.csv"
        self.sess_path = os.path.join(self.out_dir, name)
        self.sess_f = open(self.sess_path, "w", newline="")
        self.sess_w = csv.DictWriter(self.sess_f, fieldnames=CSV_FIELDS)
        self.sess_w.writeheader()
        self.status["ride"] = {**self.status["ride"], "state": "recording", "n": n, "fit": None,
                               "paused": False, "kg": kg, "ftp": ftp}
        if self.ftp_tests:
            self.ftp_tests.on_ride_start()
        if workout:
            self.save_ride_workout()
        print(f"Ride {n} started")
        self.broadcast("init", {"history": [], "laps": self.laps, "status": self.status})

    def finish_ride(self):
        """Stop recording and save the .FIT. Returns its path (None if empty)."""
        if self.control:
            self.control.to_flat("ride finished")
        if not self.recording:
            return self.fit_path
        self.sess_f.close()
        self.sess_f = None
        path = os.path.join(self.out_dir, self.ride_start.strftime("ride_%Y%m%d_%H%M%S.fit"))
        self.fit_path = path if write_fit(path, self.history, self.laps, self.status["ride"].get("kg")) else None
        self.status["ride"] = {**self.status["ride"], "state": "finished", "paused": False,
                               "fit": self.fit_path and os.path.basename(self.fit_path)}
        if self.ftp_tests:
            self.ftp_tests.on_ride_finish()
        n = len(self.history)
        print(f"Ride {self.status['ride']['n']} finished: {n // 60}:{n % 60:02d}"
              + (f" - saved {self.fit_path}" if self.fit_path else " - nothing recorded"))
        self.broadcast("status", self.status)
        return self.fit_path

    def save_ride_workout(self):
        """Keep the workout being followed next to the ride's CSV (session_1hz_2.csv ->
        workout_2.json), so the Stats page can compare the ride with its plan later. Called at
        Start, Resume, when an FTP test is stopped (the ride carries on with the workout) and when
        the workout is loaded or removed mid-ride: the last one counts, as on Live. An FTP test ride
        follows the test's own steps, so nothing is saved while one is on."""
        if not self.recording or not self.sess_path or (self.ftp_tests and self.ftp_tests.test):
            return
        path = training_log.workout_path(self.sess_path)
        wo = self.status.get("workout")
        try:
            if wo:
                with open(path, "w") as fh:
                    json.dump(wo, fh)
            elif os.path.exists(path):
                os.remove(path)
        except OSError as e:
            print(f"Could not save the ride's workout: {e}")

    def resume_ride(self):
        """Resume button: carry on with the ride that was just finished. Samples keep
        their numbering (the time in between counts as a pause), the CSV is appended
        to, and Finish writes the .FIT again under the same name."""
        if self.recording or not self.history or not self.sess_path:
            return False
        self.sess_f = open(self.sess_path, "a", newline="")
        self.sess_w = csv.DictWriter(self.sess_f, fieldnames=CSV_FIELDS)
        self.status["ride"] = {**self.status["ride"], "state": "recording", "fit": None,
                               "paused": False}
        if self.ftp_tests:
            self.ftp_tests.on_ride_resume()
        self.save_ride_workout()
        print(f"Ride {self.status['ride']['n']} resumed")
        self.broadcast("status", self.status)
        return True

    @property
    def paused(self):
        return self.recording and bool(self.status["ride"].get("paused"))

    def set_paused(self, on):
        """Pause button: while paused the ride timer stops and no samples are recorded,
        so averages, distance and energy skip the stop. The .FIT marks the gap as a
        timer stop / start (see build_fit), so Strava shows the right moving time."""
        on = bool(on)
        if not self.recording or self.paused == on:
            return False
        self.status["ride"] = {**self.status["ride"], "paused": on}
        print(f"Ride {self.status['ride']['n']} {'paused' if on else 'continued'}")
        self.broadcast("status", self.status)
        return True

    def clear(self):
        """Clear button: empty the dashboard (ride so far, laps, totals) without
        saving a .FIT. Files already in the ride folder stay on disk."""
        if self.sess_f:
            self.sess_f.close()
            self.sess_f = self.sess_w = None
        self.history, self.laps = [], [0]
        self.distance_m = self.energy_kj = 0.0
        self.ride_start = self.fit_path = self.sess_path = None
        self.status["ride"] = {**self.status["ride"], "state": "ready", "fit": None, "paused": False, "kg": None}
        if self.ftp_tests:
            self.ftp_tests.on_ride_start()        # a test in progress goes too
        print("Dashboard cleared")
        self.broadcast("init", {"history": [], "laps": self.laps, "status": self.status})

    def set_ride_kg(self, kg):
        """Weight changed in Settings mid-ride: later CSV rows and the .FIT use the new one."""
        if not self.recording:
            return False
        self.status["ride"] = {**self.status["ride"], "kg": kg}
        self.broadcast("status", self.status)
        return True

    # -- inputs ------------------------------------------------------------
    def update(self, row: dict):
        now = time.monotonic()
        for k in ("power_w", "cadence_rpm", "speed_kmh", "heart_rate_bpm"):
            v = row.get(k)
            if v is None or (k == "heart_rate_bpm" and v <= 0):
                continue                     # FTMS sends HR 0 when no strap is paired
            self.vals[k] = (v, now)
        self._push_live()

    def update_hr(self, bpm):
        """Heart rate from a dedicated HR device (watch / strap): beats trainer HR."""
        if bpm and bpm > 0:
            self.vals["hr_device"] = (bpm, time.monotonic())
            self._push_live()

    # -- instant values for the dashboard (every packet; recording stays 1 Hz) --
    def now(self):
        spd = self._get("speed_kmh", 3)
        hr = self._get("hr_device", 5)
        if hr is None:
            hr = self._get("heart_rate_bpm", 10)
        return {"power_w": round(self._get("power_w", 3) or 0),
                "cadence_rpm": round(self._get("cadence_rpm", 3) or 0),
                "speed_kmh": (0 if "speed_kmh" in self.vals else None) if spd is None else round(spd, 2),
                "heart_rate_bpm": None if hr is None else round(hr)}

    def _push_live(self):
        """Send the new numbers right away. Packets that arrive together (power and
        cadence often come from two characteristics a few ms apart) share one push."""
        if self._live_pending or not self.clients:
            return
        try:
            asyncio.get_running_loop().call_later(0.005, self._send_live)
            self._live_pending = True
        except RuntimeError:
            pass                                    # not in the event loop (tests)

    def _send_live(self):
        self._live_pending = False
        self.broadcast("live", self.now())

    def _get(self, k, max_age):
        v = self.vals.get(k)
        if v and time.monotonic() - v[1] <= max_age:
            return v[0]
        return None

    def set_status(self, **kw):
        self.status.update(kw)
        self.broadcast("status", self.status)

    def set_hr_status(self, **kw):
        self.status["hr"] = {**self.status["hr"], **kw}
        self.broadcast("status", self.status)

    def add_lap(self):
        if self.recording and len(self.history) > self.laps[-1]:
            self.laps.append(len(self.history))
            self.broadcast("laps", self.laps)

    # -- 1 Hz timeline -----------------------------------------------------
    def tick(self):
        if not self.status.get("connected"):
            return                                  # paused while disconnected
        if self.clients:
            self._send_live()                       # also clears stale numbers if packets stop
        power = self._get("power_w", 3) or 0
        cad = self._get("cadence_rpm", 3) or 0
        spd = self._get("speed_kmh", 3)
        hr = self._get("hr_device", 5)
        if hr is None:
            hr = self._get("heart_rate_bpm", 10)
        spd = 0 if spd is None and ("speed_kmh" in self.vals) else spd
        if not self.recording or self.paused:       # before Start / after Finish / paused:
            self.broadcast("preview", {             # live numbers only, not saved
                "power_w": round(power), "cadence_rpm": round(cad),
                "speed_kmh": None if spd is None else round(spd, 2),
                "heart_rate_bpm": None if hr is None else round(hr)})
            return
        self.distance_m += (spd or 0) / 3.6
        self.energy_kj += max(power, 0) / 1000
        s = {
            "t": len(self.history),
            "timestamp_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "lap": len(self.laps),
            "power_w": round(power),
            "cadence_rpm": round(cad),
            "speed_kmh": None if spd is None else round(spd, 2),
            "heart_rate_bpm": None if hr is None else round(hr),
            "distance_m": round(self.distance_m, 1),
            "energy_kj": round(self.energy_kj, 2),
            "grade_pct": self.control.current_grade() if self.control else None,
        }
        self.history.append(s)
        self.sess_w.writerow({**s, "weight_kg": self.status["ride"].get("kg"), "ftp_w": self.status["ride"].get("ftp")})
        self.sess_f.flush()
        self.broadcast("sample", s)
        if self.ftp_tests:
            self.ftp_tests.on_sample()
        return s

    # -- push to browsers --------------------------------------------------
    def broadcast(self, event, data):
        msg = f"event: {event}\ndata: {json.dumps(data)}\n\n".encode()
        now = time.monotonic()
        for q in list(self.clients):
            if event == "live" and getattr(q, "live_gap", 0):
                if now - q.live_last < q.live_gap - 0.05:
                    continue                        # this tab asked for fewer updates
                q.live_last = now
            try:
                q.put_nowait(msg)
            except asyncio.QueueFull:
                pass

    def close(self):
        if self.sess_f:
            self.sess_f.close()


async def ticker(live: Live, duration: float):
    start = nxt = time.monotonic()
    while True:
        nxt += 1
        now = time.monotonic()
        if nxt < now - 1:                 # fell far behind (laptop slept): resync
            nxt = now + 1
        await asyncio.sleep(max(0.0, nxt - now))
        live.tick()
        if duration and time.monotonic() - start >= duration:
            return
