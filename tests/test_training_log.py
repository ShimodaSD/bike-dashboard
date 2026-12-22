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
import fit_file  # noqa: E402
import live_state  # noqa: E402
import training_log as tlog  # noqa: E402
from garmin_rides import same_ride  # noqa: E402
from helpers.http import request, serve  # noqa: E402

T0 = datetime(2026, 12, 1, 18, 0, tzinfo=timezone.utc)


def write_ride(rides, folder, powers, name="session_1hz.csv", ftp=None, kg=None, hr=None, start=T0):
    os.makedirs(os.path.join(rides, folder), exist_ok=True)
    path = os.path.join(rides, folder, name)
    with open(path, "w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=live_state.CSV_FIELDS)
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

    def test_np_matches_the_fit(self):
        pw = [150 + (i % 90) * 3 for i in range(900)]
        rows = [{"power_w": p, "cadence_rpm": 90, "heart_rate_bpm": None, "speed_kmh": 30} for p in pw]
        assert tlog.normalized_power(pw) == pytest.approx(fit_file._summary(rows)["np"])

    def test_a_ride(self, tmp_path):
        path = write_ride(str(tmp_path), "x2max_1", [200] * 1200 + [0] * 60, ftp=250, kg=72.5, hr=140)
        s = tlog.summarize(path)
        assert s["secs"] == 1260 and s["moving"] == 1200
        assert s["avg_w"] == round(200 * 1200 / 1260) and s["max_w"] == 200
        assert s["np_w"] > s["avg_w"]
        assert s["best"]["1200"] == 200
        assert s["ftp_w"] == 250 and s["kg"] == 72.5 and s["avg_hr"] == 140
        assert s["start"] == T0.isoformat(timespec="seconds")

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


class TestHttp:
    @pytest.fixture
    def live(self, tmp_path):
        lv = live_state.Live(str(tmp_path / "rides" / "x2max_now"))
        rides = str(tmp_path / "rides")
        write_ride(rides, "x2max_1", [210] * 600, ftp=240)
        lv.log = tlog.TrainingLog(rides, str(tmp_path / "c.json"), lv)
        yield lv
        lv.close()

    def test_log_and_ride_csv(self, live):
        async def steps(port):
            code, _, body = await request(port, "GET", "/log")
            assert code == 200
            rides = json.loads(body)["rides"]
            assert rides[0]["id"] == "x2max_1/session_1hz.csv" and rides[0]["ftp_w"] == 240
            assert json.loads(body)["ftp_tests"] == []
            code, hdrs, body = await request(port, "GET", "/log/ride.csv?id=x2max_1/session_1hz.csv")
            assert code == 200 and body.startswith(b"t,timestamp_utc")
            code, _, _ = await request(port, "GET", "/log/ride.csv?id=../../etc/passwd")
            assert code == 404

        async def go():
            async with serve(live) as port:
                await steps(port)
        asyncio.run(go())


class TestFtpSaved:
    def test_start_saves_the_ftp_with_each_second(self, tmp_path):
        live = live_state.Live(str(tmp_path))
        live.status["connected"] = True
        live.start_ride(kg=70.0, ftp=255)
        live.vals["power_w"] = (200, __import__("time").monotonic())
        live.tick()
        live.finish_ride()
        live.close()
        with open(os.path.join(str(tmp_path), "session_1hz.csv"), newline="") as fh:
            row = next(csv.DictReader(fh))
        assert row["ftp_w"] == "255" and row["weight_kg"] == "70.0"

    @pytest.mark.parametrize("q,ftp", [("?ftp=255", 255), ("?ftp=9999", None), ("?ftp=nan", None), ("", None)])
    def test_start_takes_the_ftp_from_the_dashboard(self, tmp_path, q, ftp):
        live = live_state.Live(str(tmp_path))

        async def go():
            async with serve(live) as port:
                await request(port, "POST", "/start" + q)
        asyncio.run(go())
        assert live.status["ride"]["ftp"] == ftp
        live.finish_ride()
        live.close()


class TestRideWorkout:
    """The workout a ride followed is saved next to its CSV, for the Stats page."""
    WO = {"name": "Sweet spot", "total": 600, "segs": [
        {"dur": 600, "lo": 0.9, "hi": 0.9, "unit": "ftp", "cad": None, "name": "Steady"}]}

    def test_paths(self):
        assert tlog.workout_path(os.path.join("r", "f", "session_1hz.csv")) == os.path.join("r", "f", "workout.json")
        assert tlog.workout_path(os.path.join("r", "f", "session_1hz_3.csv")) == os.path.join("r", "f", "workout_3.json")

    def test_start_saves_it_and_removing_it_mid_ride_drops_it(self, tmp_path):
        live = live_state.Live(str(tmp_path))
        live.status["workout"] = self.WO
        live.start_ride()
        path = os.path.join(str(tmp_path), "workout.json")
        with open(path) as fh:
            assert json.load(fh)["name"] == "Sweet spot"
        live.status["workout"] = None
        live.save_ride_workout()
        assert not os.path.exists(path)
        live.finish_ride()
        live.close()

    def test_no_workout_without_a_ride(self, tmp_path):
        live = live_state.Live(str(tmp_path))
        live.status["workout"] = self.WO
        live.save_ride_workout()
        assert not os.path.exists(os.path.join(str(tmp_path), "workout.json"))
        live.close()

    def test_ftp_test_leaves_it_out(self, tmp_path):
        live = live_state.Live(str(tmp_path))
        live.status["workout"] = self.WO
        live.start_ride(workout=False)
        assert not os.path.exists(os.path.join(str(tmp_path), "workout.json"))
        live.finish_ride()
        live.close()

    def test_log_names_it_and_serves_it(self, tmp_path):
        rides = str(tmp_path / "rides")
        csv_path = write_ride(rides, "x2max_1", [210] * 600)
        log = tlog.TrainingLog(rides, str(tmp_path / "c.json"))
        assert log.rides()[0]["workout"] is None
        with open(tlog.workout_path(csv_path), "w") as fh:
            json.dump(self.WO, fh)
        os.utime(tlog.workout_path(csv_path), (1, 1))         # a new stamp even within the same second
        assert log.rides()[0]["workout"] == "Sweet spot"
        assert log.workout_file("x2max_1/session_1hz.csv") == tlog.workout_path(csv_path)
        assert log.workout_file("../x/session_1hz.csv") is None
        lv = live_state.Live(str(tmp_path / "rides" / "x2max_now"))
        lv.log = log

        async def go():
            async with serve(lv) as port:
                code, _, body = await request(port, "GET", "/log/workout.json?id=x2max_1/session_1hz.csv")
                assert code == 200 and json.loads(body)["name"] == "Sweet spot"
                code, _, _ = await request(port, "GET", "/log/workout.json?id=x2max_2/session_1hz.csv")
                assert code == 404
        asyncio.run(go())
        lv.close()


class TestRideWorkoutFollowsTheRide:
    WO = TestRideWorkout.WO

    def test_resume_saves_the_workout_loaded_after_finish(self, tmp_path):
        live = live_state.Live(str(tmp_path))
        live.status["connected"] = True
        live.start_ride()
        live.vals["power_w"] = (200, __import__("time").monotonic())
        live.tick()
        live.finish_ride()
        live.status["workout"] = self.WO
        assert live.resume_ride()
        assert os.path.exists(os.path.join(str(tmp_path), "workout.json"))
        live.finish_ride()
        live.close()

    def test_an_ftp_test_ride_saves_none_until_it_is_stopped(self, tmp_path):
        from ftp_test import FtpTests
        live = live_state.Live(str(tmp_path))
        live.ftp_tests = FtpTests(live, str(tmp_path / "ftp.json"))
        live.status["workout"] = self.WO
        live.ftp_tests.start(200)
        path = os.path.join(str(tmp_path), "workout.json")
        live.ftp_tests.test = {**live.ftp_tests.test, "state": "done"}
        live.save_ride_workout()                         # loading a workout after the test is done
        assert not os.path.exists(path)
        live.ftp_tests.cancel()                          # the ride carries on as a normal ride
        assert os.path.exists(path)
        live.finish_ride()
        live.close()
