"""Training log (logger/training_log.py): ride summaries from rides/, their cache, the /log endpoints,
the FTP saved with each ride, and Garmin rides that were also recorded here."""
import asyncio
import csv
import json
import os
import sys
from datetime import datetime, timedelta, timezone

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "logger"))
import ride_files  # noqa: E402
import training_log as tlog  # noqa: E402
from garmin_rides import same_ride  # noqa: E402
from helpers.engine import Engine, new_hub  # noqa: E402
from helpers.http import request, serve  # noqa: E402

T0 = datetime(2026, 12, 1, 18, 0, tzinfo=timezone.utc)


def write_ride(rides, folder, powers, name="session_1hz.csv", ftp=None, kg=None, hr=None, start=T0):
    os.makedirs(os.path.join(rides, folder), exist_ok=True)
    path = os.path.join(rides, folder, name)
    with open(path, "w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=ride_files.CSV_FIELDS)
        w.writeheader()
        for i, p in enumerate(powers):
            w.writerow({"t": i, "timestamp_utc": (start + timedelta(seconds=i)).isoformat(timespec="seconds"),
                        "lap": 1, "power_w": p, "cadence_rpm": 90 if p else 0, "speed_kmh": 30,
                        "heart_rate_bpm": hr, "distance_m": i * 8.3, "energy_kj": 0, "grade_pct": "",
                        "weight_kg": kg or "", "ftp_w": ftp or ""})
    return path


class TestSummary:
    def test_best_powers(self):
        pw = [100] * 600 + [400] * 60 + [100] * 600
        b = tlog.best_powers(pw)
        assert b["5"] == 400 and b["60"] == 400
        assert b["300"] == round((400 * 60 + 100 * 240) / 300)
        assert "1200" in b and "3600" not in b                   # the ride is shorter than an hour

    def test_normalized_power(self):
        """The dashboard's rule: 30 s rolling average, full windows only."""
        assert tlog.normalized_power([200] * 900) == pytest.approx(200)
        assert tlog.normalized_power([200] * 29) is None
        pw = [150 + (i % 90) * 3 for i in range(900)]
        assert tlog.normalized_power(pw) == pytest.approx(296.98583194613195)

    def test_a_ride(self, tmp_path):
        path = write_ride(str(tmp_path), "x2max_1", [200] * 1200 + [0] * 60, ftp=250, kg=72.5, hr=140)
        s = tlog.summarize(path)
        assert s["secs"] == 1260 and s["moving"] == 1200
        assert s["avg_w"] == round(200 * 1200 / 1260) and s["max_w"] == 200
        assert s["np_w"] > s["avg_w"]
        assert s["best"]["1200"] == 200
        assert s["ftp_w"] == 250 and s["kg"] == 72.5 and s["avg_hr"] == 140
        assert s["start"] == T0.isoformat(timespec="seconds")

    def test_counts_the_seconds_with_a_heart_rate(self, tmp_path):
        """The efficiency trend leaves out a ride whose strap dropped out."""
        path = write_ride(str(tmp_path), "x2max_1", [200] * 900, hr=140)
        assert tlog.summarize(path)["hr_secs"] == 900
        with open(path, newline="") as fh:
            rows = list(csv.DictReader(fh))
        with open(path, "w", newline="") as fh:
            w = csv.DictWriter(fh, fieldnames=ride_files.CSV_FIELDS)
            w.writeheader()
            w.writerows({**r, "heart_rate_bpm": r["heart_rate_bpm"] if i < 300 else ""} for i, r in enumerate(rows))
        s = tlog.summarize(path)
        assert s["hr_secs"] == 300 and s["avg_hr"] == 140

    def test_short_rides_and_no_power(self, tmp_path):
        assert tlog.summarize(write_ride(str(tmp_path), "a", [200] * 100)) is None
        s = tlog.summarize(write_ride(str(tmp_path), "b", [0] * 600, hr=120))
        assert s["avg_w"] is None and s["np_w"] is None and s["best"] == {} and s["avg_hr"] == 120


class TestLog:
    def test_reads_every_ride_newest_first_and_caches(self, tmp_path):
        rides, cache = str(tmp_path / "rides"), str(tmp_path / "config" / "training_log.json")
        write_ride(rides, "x2max_1", [180] * 600)
        write_ride(rides, "x2max_2", [220] * 600, start=T0 + timedelta(days=1))
        write_ride(rides, "x2max_2", [240] * 700, name="session_1hz_2.csv", start=T0 + timedelta(days=1, hours=2))
        log = tlog.TrainingLog(rides, cache)
        assert [r["id"] for r in log.rides()] == ["x2max_2/session_1hz_2.csv", "x2max_2/session_1hz.csv", "x2max_1/session_1hz.csv"]
        assert os.path.exists(cache)
        again = tlog.TrainingLog(rides, cache)                 # from the cache, without reading the CSVs
        again.cache["x2max_1/session_1hz.csv"]["ride"]["avg_w"] = 999
        assert {r["avg_w"] for r in again.rides()} >= {999}

    def test_summaries_from_an_older_logger_are_read_again(self, tmp_path):
        rides, cache = str(tmp_path / "rides"), str(tmp_path / "c.json")
        write_ride(rides, "x2max_1", [180] * 600, hr=130)
        tlog.TrainingLog(rides, cache).rides()
        with open(cache) as fh:
            data = json.load(fh)
        data["version"] = 1
        del data["rides"]["x2max_1/session_1hz.csv"]["ride"]["hr_secs"]
        with open(cache, "w") as fh:
            json.dump(data, fh)
        assert tlog.TrainingLog(rides, cache).rides()[0]["hr_secs"] == 600

    def test_rereads_a_changed_ride_and_drops_a_deleted_one(self, tmp_path):
        rides, cache = str(tmp_path / "rides"), str(tmp_path / "c.json")
        path = write_ride(rides, "x2max_1", [180] * 600)
        log = tlog.TrainingLog(rides, cache)
        assert log.rides()[0]["avg_w"] == 180
        write_ride(rides, "x2max_1", [200] * 650)               # Resume ride appended to it
        os.utime(path, (1, 1))
        assert log.rides()[0]["avg_w"] == 200
        os.remove(path)
        assert log.rides() == []

    def test_demo_rides_are_left_out(self, tmp_path):
        rides = str(tmp_path / "rides")
        write_ride(rides, "x2max_demo", [200] * 600)
        tlog.mark_demo(os.path.join(rides, "x2max_demo"))
        write_ride(rides, "x2max_real", [200] * 600)
        assert [r["id"] for r in tlog.TrainingLog(rides, str(tmp_path / "c.json")).rides()] == ["x2max_real/session_1hz.csv"]

    def test_the_ride_being_recorded_is_left_out(self, tmp_path):
        rides = str(tmp_path / "rides")
        path = write_ride(rides, "x2max_now", [200] * 600)

        class Recording:
            recording, sess_path = True, path
        assert tlog.TrainingLog(rides, str(tmp_path / "c.json"), Recording()).rides() == []

    def test_csv_path_stays_inside_rides(self, tmp_path):
        rides = str(tmp_path / "rides")
        write_ride(rides, "x2max_1", [200] * 600)
        log = tlog.TrainingLog(rides, str(tmp_path / "c.json"))
        assert log.csv_path("x2max_1/session_1hz.csv").endswith("session_1hz.csv")
        for bad in ("../secrets/session_1hz.csv", "x2max_1/../../x.csv", "x2max_1/raw_packets.csv",
                    "session_1hz.csv", "/etc/passwd", None, "x2max_1\\session_1hz.csv"):
            assert log.csv_path(bad) is None


def test_garmin_rides_recorded_here_are_left_out():
    local = [{"start": "2026-12-01T18:00:00+00:00"}]
    here = T0.astimezone().strftime("%Y-%m-%d %H:%M:%S")
    other = (T0 + timedelta(days=2)).astimezone().strftime("%Y-%m-%d %H:%M:%S")
    rows = [{"id": 1, "date": here}, {"id": 2, "date": other}]
    assert [g["id"] for g in tlog.garmin_only(rows, local, same_ride)] == [2]


WO = {"name": "Sweet spot", "total": 600, "segs": [
    {"dur": 600, "lo": 0.9, "hi": 0.9, "unit": "ftp", "cad": None, "name": "Steady"}]}


class TestHttp:
    @pytest.fixture
    def hub(self, tmp_path):
        h = new_hub(tmp_path, "x2max_now")
        write_ride(str(tmp_path / "rides"), "x2max_1", [210] * 600, ftp=240)
        h.log = tlog.TrainingLog(str(tmp_path / "rides"), str(tmp_path / "c.json"), h)
        h.settings.save("ftpTests", [{"id": "a", "ftp": 240}])
        yield h
        h.files.close()

    def test_log_and_ride_csv(self, hub):
        async def go():
            async with serve(hub) as port:
                code, _, body = await request(port, "GET", "/log")
                assert code == 200
                rides = json.loads(body)["rides"]
                assert rides[0]["id"] == "x2max_1/session_1hz.csv" and rides[0]["ftp_w"] == 240
                assert json.loads(body)["ftp_tests"] == [{"id": "a", "ftp": 240}]
                code, hdrs, body = await request(port, "GET", "/log/ride.csv?id=x2max_1/session_1hz.csv")
                assert code == 200 and body.startswith(b"t,timestamp_utc")
                code, _, _ = await request(port, "GET", "/log/ride.csv?id=../../etc/passwd")
                assert code == 404
        asyncio.run(go())

    def test_ride_written_by_the_engine_tab_is_logged_once_finished(self, hub):
        e = Engine(hub, run="x2max_now")
        e.start_ride(ftp=250, kg=70)
        e.seconds(400)
        assert [r["id"] for r in hub.log.rides()] == ["x2max_1/session_1hz.csv"]        # still recording
        e.ride(state="finished")
        new = next(r for r in hub.log.rides() if r["id"].startswith("x2max_now"))
        assert (new["secs"], new["avg_w"], new["ftp_w"], new["kg"]) == (400, 200, 250, 70)

    def test_names_the_workout_and_serves_it(self, hub, tmp_path):
        csv_path = str(tmp_path / "rides" / "x2max_1" / "session_1hz.csv")
        assert hub.log.rides()[0]["workout"] is None
        with open(tlog.workout_path(csv_path), "w") as fh:
            json.dump(WO, fh)
        os.utime(tlog.workout_path(csv_path), (1, 1))         # a new stamp even within the same second
        assert hub.log.rides()[0]["workout"] == "Sweet spot"
        assert hub.log.workout_file("../x/session_1hz.csv") is None

        async def go():
            async with serve(hub) as port:
                code, _, body = await request(port, "GET", "/log/workout.json?id=x2max_1/session_1hz.csv")
                assert code == 200 and json.loads(body)["name"] == "Sweet spot"
                code, _, _ = await request(port, "GET", "/log/workout.json?id=x2max_2/session_1hz.csv")
                assert code == 404
        asyncio.run(go())


def test_workout_paths():
    assert tlog.workout_path(os.path.join("r", "f", "session_1hz.csv")) == os.path.join("r", "f", "workout.json")
    assert tlog.workout_path(os.path.join("r", "f", "session_1hz_3.csv")) == os.path.join("r", "f", "workout_3.json")
