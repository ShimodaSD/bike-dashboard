"""The files of each ride, written while the engine tab records it (hub.py):

  rides/<run>/session_1hz.csv     one row a second (session_1hz_2.csv for the run's second ride ...)
  rides/<run>/workout.json        the workout the ride followed, for the Stats page
  rides/<run>/ride_<date>.fit     sent by the engine tab at Finish
  rides/<run>/raw_packets.csv     every Bluetooth packet as raw hex

A second is on disk as soon as the browser sent it. sync() takes the ride so far and only adds what
is missing, so a push sent twice, a reloaded tab, a restarted logger or a disk that was full for a
while can't repeat or lose seconds.
"""
import contextlib
import csv
import json
import os
import re

import training_log

SESSION_FIELDS = ["t", "timestamp_utc", "lap", "power_w", "cadence_rpm",
                  "speed_kmh", "heart_rate_bpm", "distance_m", "energy_kj", "grade_pct"]
CSV_FIELDS = SESSION_FIELDS + ["weight_kg", "ftp_w"]   # + the rider's weight and FTP (blank if not set)
RAW_FIELDS = ["timestamp_utc", "service", "characteristic", "length", "hex"]
FIT_NAME = re.compile(r"ride_\d{8}_\d{6}\.fit")
FOLDER = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]*")


class RideFiles:
    def __init__(self, out_dir):
        self.out_dir = os.path.abspath(out_dir)
        self.parent, self.run_dir = os.path.split(self.out_dir)
        self.key = None                    # (run folder, ride number) of the open ride
        self.csv_path = None
        self.fit_path = None
        self.rows = 0                      # seconds of this ride on disk
        self.fh = self.writer = None
        self.raw_fh = self.raw_writer = None
        self.workout = None                # the workout saved with this ride

    # -- the 1 Hz CSV ----------------------------------------------------------
    def sync(self, status, history):
        """Bring the ride's files up to `history`."""
        ride = status["ride"]
        key = (ride.get("dir"), ride.get("n"))
        if key != self.key or not history or not self.csv_path:
            self._close_csv()
            self.key, self.csv_path, self.fit_path, self.rows, self.workout = key, None, None, 0, None
            if not history:
                return
            self._find(ride, history[0].get("timestamp_utc"))
        if len(history) > self.rows:
            if not self.fh:
                new = self.rows == 0
                self.fh = open(self.csv_path, "w" if new else "a", newline="")
                self.writer = csv.DictWriter(self.fh, fieldnames=CSV_FIELDS, extrasaction="ignore")
                if new:
                    self.writer.writeheader()
            size = os.fstat(self.fh.fileno()).st_size
            try:
                for s in history[self.rows:]:
                    self.writer.writerow({**s, "weight_kg": ride.get("kg"), "ftp_w": ride.get("ftp")})
                self.fh.flush()
            except OSError:                      # disk full: back to the last whole second, the next sync() adds the rest
                with contextlib.suppress(OSError):
                    self.fh.close()
                self.fh = self.writer = None
                with contextlib.suppress(OSError):
                    os.truncate(self.csv_path, size)
                raise
            self.rows = len(history)
        if ride.get("state") == "recording":
            self.fit_path = None                 # resumed: Finish sends a new one
            self._sync_workout(status)
        else:
            self._close_csv()

    def _find(self, ride, first):
        """Where this ride goes. After the logger was restarted mid-ride that is the file it was
        already in; a file that holds another ride is never touched."""
        folder = str(ride.get("dir") or "")
        out = os.path.join(self.parent, folder)
        if not FOLDER.fullmatch(folder) or not os.path.isdir(out):
            out = self.out_dir
        n = max(1, int(ride.get("n") or 1))
        while True:
            path = os.path.join(out, "session_1hz.csv" if n == 1 else f"session_1hz_{n}.csv")
            rows = self._read(path)
            if not rows or rows[0].get("timestamp_utc") == first:
                break
            n += 1
        self.csv_path, self.rows = path, len(rows)
        fit = ride.get("fit")
        if fit and FIT_NAME.fullmatch(str(fit)) and os.path.isfile(os.path.join(out, fit)):
            self.fit_path = os.path.join(out, fit)

    @staticmethod
    def _read(path):
        try:
            with open(path, newline="") as fh:
                return list(csv.DictReader(fh))
        except OSError:
            return []

    def _close_csv(self):
        if self.fh:
            self.fh.close()
        self.fh = self.writer = None

    def _sync_workout(self, status):
        """The workout being followed, next to the CSV: the last one loaded while recording counts.
        An FTP test follows its own steps, so nothing is kept while one is on."""
        if (status.get("ftp") or {}).get("test"):
            return
        wo = status.get("workout")
        if wo == self.workout:
            return
        path = training_log.workout_path(self.csv_path)
        try:
            if wo:
                with open(path, "w") as fh:
                    json.dump(wo, fh)
            elif os.path.exists(path):
                os.remove(path)
            self.workout = wo
        except OSError as e:
            print(f"Could not save the ride's workout: {e}")

    # -- the .FIT ----------------------------------------------------------------
    def save_fit(self, name, data):
        """The finished ride's .FIT, next to its CSV. ValueError if it isn't one."""
        if not FIT_NAME.fullmatch(name or "") or data[8:12] != b".FIT" or not self.csv_path:
            raise ValueError("not a ride's .FIT")
        path = os.path.join(os.path.dirname(self.csv_path), name)
        try:
            with open(path + ".tmp", "wb") as fh:
                fh.write(data)
            os.replace(path + ".tmp", path)
        except OSError:
            with contextlib.suppress(OSError):
                os.remove(path + ".tmp")
            raise
        self.fit_path = path
        print(f"Saved {path}")

    # -- raw packets ---------------------------------------------------------------
    def add_raw(self, rows):
        """[[time, service, characteristic, hex], ...], for looking into an odd trainer later."""
        if not self.raw_fh:
            self.raw_fh = open(os.path.join(self.out_dir, "raw_packets.csv"), "a", newline="")
            self.raw_writer = csv.writer(self.raw_fh)
            if self.raw_fh.tell() == 0:
                self.raw_writer.writerow(RAW_FIELDS)
        try:
            for ts, svc, char, data in rows:
                self.raw_writer.writerow([ts, svc, char, len(data) // 2, data])
            self.raw_fh.flush()
        except OSError:                          # what is left unwritten would fail again in close()
            with contextlib.suppress(OSError):
                self.raw_fh.close()
            self.raw_fh = None
            raise

    def close(self):
        self._close_csv()
        if self.raw_fh:
            self.raw_fh.close()
            self.raw_fh = None
