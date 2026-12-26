"""Settings the logger keeps for the engine tab. The files are the ones older versions wrote, so nobody
loses their FTP results, climb feel or workout."""
import json

import pytest

from settings_store import Settings

WO = {"name": "Sweet spot", "total": 999, "segs": [
    {"dur": 600, "lo": 0.5, "hi": 0.7, "unit": "ftp", "cad": None, "name": "Warm-up", "extra": "dropped"},
    {"dur": 300, "lo": 180, "hi": 180, "unit": "w", "cad": 90, "hr": None, "name": "Steady"}]}
RESULT = {"id": "20261119-073000", "date": "2026-11-19T07:30:00", "ftp": 238, "avg_w": 250}
CLIMB = {"id": "1a2b3c4d-1500-virtual", "name": "Sa Calobra", "total": 9400.5, "splits": list(range(101)),
         "runs": [{"key": "2026-12-01T18:00:00Z@0", "date": "2026-12-01T19:00:00Z", "secs": 100}]}


def test_reads_what_older_versions_saved(tmp_path):
    (tmp_path / "trainer.json").write_text('{"difficulty": 50, "crr": 0.004, "cw": 0.51}')
    (tmp_path / "ftp_tests.json").write_text(json.dumps({"results": [RESULT, {"no": "id"}]}))
    (tmp_path / "workout.json").write_text(json.dumps(WO))
    (tmp_path / "devices.json").write_text('{"trainer": {"mode": "device", "address": "A-B", "name": "THINK X2MAX"}}')
    v = Settings(str(tmp_path)).values
    assert v["sim"]["difficulty"] == 50 and v["ftpTests"] == [RESULT] and v["devices"]["trainer"]["name"] == "THINK X2MAX"
    assert v["workout"]["name"] == "Sweet spot"


def test_saves_in_the_same_files_and_reads_them_again(tmp_path):
    s = Settings(str(tmp_path / "config"))
    s.save("ftpTests", [RESULT])
    s.save("workout", WO)
    s.save("sim", {"difficulty": 80})
    s.save("climbs", [CLIMB])
    assert json.loads((tmp_path / "config" / "ftp_tests.json").read_text()) == {"results": [RESULT]}
    again = Settings(str(tmp_path / "config")).values
    assert again == s.values
    assert again["workout"]["total"] == 900 and "extra" not in again["workout"]["segs"][0]       # cleaned
    s.save("workout", None)
    assert not (tmp_path / "config" / "workout.json").exists()


def test_climb_times_drop_only_the_broken_ones(tmp_path):
    s = Settings(str(tmp_path))
    s.save("climbs", [{**CLIMB, "extra": 1}, {**CLIMB, "splits": [1, 2]}, {**CLIMB, "runs": []}, "x", {**CLIMB, "total": "far"}])
    assert s.values["climbs"] == [CLIMB]
    assert json.loads((tmp_path / "climb_times.json").read_text()) == {"climbs": [CLIMB]}


@pytest.mark.parametrize("name", ["trainer.json", "ftp_tests.json", "climb_times.json", "workout.json", "devices.json"])
@pytest.mark.parametrize("text", ["", "not json", "[]", "3"])
def test_missing_or_broken_files_mean_defaults(tmp_path, name, text):
    (tmp_path / name).write_text(text)
    assert Settings(str(tmp_path)).values == {"sim": {}, "ftpTests": [], "climbs": [], "workout": None, "devices": {}}


@pytest.mark.parametrize("key,value", [("nope", 1), ("sim", []), ("ftpTests", {}), ("climbs", {}), ("workout", []), ("workout", {"segs": []}),
                                       ("workout", {"segs": [{"dur": 1e9}]}), ("workout", {"segs": [{"dur": 60, "lo": "x"}]})])
def test_refuses_what_isnt_a_setting(tmp_path, key, value):
    s = Settings(str(tmp_path / "config"))
    with pytest.raises(ValueError):
        s.save(key, value)
    assert not (tmp_path / "config").exists()


def test_demo_reads_and_writes_nothing(tmp_path):
    (tmp_path / "ftp_tests.json").write_text(json.dumps({"results": [RESULT]}))
    s = Settings(str(tmp_path), demo=True)
    assert s.values["ftpTests"] == []
    s.save("workout", WO)
    assert s.values["workout"]["name"] == "Sweet spot" and not (tmp_path / "workout.json").exists()
