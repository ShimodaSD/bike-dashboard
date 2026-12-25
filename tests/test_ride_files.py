"""The files of a ride: the 1 Hz CSV, its workout, the .FIT and the raw packets."""
import csv
import json
import os
import resource

import pytest

from helpers.engine import FIT, RUN, Engine, new_hub

WO = {"name": "Sweet spot", "total": 600, "segs": [{"dur": 600, "lo": 0.9, "hi": 0.9, "unit": "ftp", "cad": None}]}


@pytest.fixture
def hub(tmp_path):
    h = new_hub(tmp_path)
    yield h
    h.files.close()


@pytest.fixture
def e(hub):
    return Engine(hub)


def rows(path):
    with open(path, newline="") as fh:
        return list(csv.DictReader(fh))


def folder(hub):
    return sorted(os.listdir(hub.files.out_dir))


class TestCsv:
    def test_each_second_is_on_disk_at_once_with_weight_and_ftp(self, hub, e):
        e.start_ride(kg=72.5, ftp=255)
        e.seconds(1)
        (row,) = rows(hub.files.csv_path)
        assert row["weight_kg"] == "72.5" and row["ftp_w"] == "255" and row["power_w"] == "200" and row["heart_rate_bpm"] == ""
        assert list(row)[:4] == ["t", "timestamp_utc", "lap", "power_w"]
        e.ride(kg=71)                                        # changed mid-ride
        e.seconds(1)
        assert [r["weight_kg"] for r in rows(hub.files.csv_path)] == ["72.5", "71"]

    def test_nothing_is_written_before_the_first_second(self, hub, e):
        e.set(workout=WO)
        e.start_ride()
        assert folder(hub) == []

    def test_second_ride_gets_its_own_files(self, hub, e):
        e.start_ride()
        e.seconds(2)
        e.ride(state="finished")
        e.start = e.start.replace(hour=11)
        e.start_ride()
        e.seconds(3)
        assert folder(hub) == ["session_1hz.csv", "session_1hz_2.csv"]
        assert len(rows(hub.files.csv_path)) == 3

    def test_finish_and_resume_append(self, hub, e):
        e.start_ride()
        e.seconds(5)
        e.ride(state="finished")
        assert hub.files.fh is None
        e.ride(state="recording")
        e.seconds(3)
        assert [r["t"] for r in rows(hub.files.csv_path)] == [str(t) for t in range(8)]

    def test_never_writes_over_another_ride(self, hub, e):
        """Same number, another ride (a stale tab): it moves on to a free name."""
        e.start_ride()
        e.seconds(2)
        first = hub.files.csv_path
        hub.files.key = None
        e.start = e.start.replace(hour=15)
        e.history = []
        e.seconds(4, push=False)
        e.whole_ride()
        assert len(rows(first)) == 2 and hub.files.csv_path.endswith("session_1hz_2.csv")

    @pytest.mark.parametrize("bad", ["../../etc", "/tmp", "..", "", "nope", None, ".hidden"])
    def test_stays_inside_the_rides_folder(self, hub, e, bad):
        e.start_ride(dir=bad)
        e.seconds(1)
        assert os.path.dirname(hub.files.csv_path) == hub.files.out_dir


class TestWorkout:
    def path(self, hub):
        return os.path.join(hub.files.out_dir, "workout.json")

    def test_follows_what_is_loaded_while_recording(self, hub, e):
        e.set(workout=WO)
        e.start_ride()
        e.seconds(1)
        with open(self.path(hub)) as fh:
            assert json.load(fh)["name"] == "Sweet spot"
        e.set(workout=None)
        assert not os.path.exists(self.path(hub))
        e.ride(state="finished")
        e.set(workout=WO)                                      # for the next ride
        assert not os.path.exists(self.path(hub))
        e.ride(state="recording")                              # resumed: it counts now
        assert os.path.exists(self.path(hub))

    def test_an_ftp_test_ride_has_none_until_the_test_is_stopped(self, hub, e):
        e.set(workout=WO, ftp={"test": {"state": "done"}, "results": []})
        e.start_ride()
        e.seconds(1)
        assert not os.path.exists(self.path(hub))
        e.set(ftp={"test": None, "results": []})
        assert os.path.exists(self.path(hub))


class TestFit:
    NAME = "ride_20260301_090000.fit"

    def test_saved_next_to_the_csv_and_again_after_resume(self, hub, e):
        e.start_ride()
        e.seconds(2)
        e.ride(state="finished", fit=self.NAME)
        hub.files.save_fit(self.NAME, FIT)
        assert hub.files.fit_path == os.path.join(hub.files.out_dir, self.NAME)
        e.ride(state="recording", fit=None)
        assert hub.files.fit_path is None
        e.ride(state="finished", fit=self.NAME)
        hub.files.save_fit(self.NAME, FIT + b"more")
        assert os.path.getsize(hub.files.fit_path) == len(FIT) + 4
        assert folder(hub) == [self.NAME, "session_1hz.csv"]

    @pytest.mark.parametrize("name,data", [("../x.fit", FIT), ("ride_20260301_090000.fit/..", FIT), (None, FIT), (NAME, b"nope")])
    def test_only_a_fit_with_a_ride_name(self, hub, e, name, data):
        e.start_ride()
        e.seconds(1)
        with pytest.raises(ValueError):
            hub.files.save_fit(name, data)

    def test_not_without_a_ride(self, hub):
        with pytest.raises(ValueError):
            hub.files.save_fit(self.NAME, FIT)


def test_raw_packets(hub, e):
    hub.push([["raw", [["2026-03-01T09:00:00.123Z", "1826", "2ad2", "4402c409"]]]])
    (row,) = rows(os.path.join(hub.files.out_dir, "raw_packets.csv"))
    assert row["length"] == "4" and row["hex"] == "4402c409" and RUN in hub.files.out_dir


@pytest.fixture
def full_disk():
    """full_disk(n): from now on no file can grow past n bytes (a real write error); full_disk(): space again."""
    soft, hard = resource.getrlimit(resource.RLIMIT_FSIZE)

    def limit(n=soft):
        resource.setrlimit(resource.RLIMIT_FSIZE, (n, hard))
    yield limit
    limit()


class TestFullDisk:
    def test_every_second_is_there_once_there_is_space_again(self, hub, e, full_disk):
        e.start_ride()
        e.seconds(5)
        full_disk(os.path.getsize(hub.files.csv_path) + 100)         # room for a second and a bit
        failed = 0
        for _ in range(20):
            try:
                e.seconds(1)
            except OSError:
                failed += 1
        assert failed == 19
        with open(hub.files.csv_path) as fh:
            assert fh.read().endswith("\n")                           # no half-written second
        with pytest.raises(OSError):
            e.ride(state="finished")                                 # the tab tries again ...
        full_disk()
        e.ride(state="finished")                                     # ... until it works
        assert [r["t"] for r in rows(hub.files.csv_path)] == [str(t) for t in range(25)]

    def test_fit_that_does_not_fit_leaves_nothing_behind(self, hub, e, full_disk):
        name = "ride_20260301_090000.fit"
        e.start_ride()
        e.seconds(2)
        e.ride(state="finished", fit=name)
        full_disk(1000)
        with pytest.raises(OSError):
            hub.files.save_fit(name, FIT + bytes(5000))
        assert folder(hub) == ["session_1hz.csv"] and hub.files.fit_path is None

    def test_the_logger_still_stops_cleanly(self, hub, e, full_disk):
        full_disk(200)
        with pytest.raises(OSError):
            hub.push([["raw", [["2026-03-01T09:00:00Z", "1826", "2ad2", "00" * 200]]]])
        hub.files.close()
