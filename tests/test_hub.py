"""Who runs the ride, what other screens see, and that no second is lost when tabs or the logger come and go."""
import asyncio
import csv
import os

import pytest

from helpers.engine import RUN, Engine, events, new_hub, sample
from hub import Client, Gap


@pytest.fixture
def hub(tmp_path):
    h = new_hub(tmp_path)
    yield h
    h.files.close()


def rows(hub):
    with open(hub.files.csv_path, newline="") as fh:
        return list(csv.DictReader(fh))


class TestWhoRunsTheRide:
    def test_first_tab_with_bluetooth_gets_settings_and_ride(self, hub):
        phone = Client("phone", can_run=False)
        hub.join(phone)
        assert events(phone)[0] == ("engine", {"owner": False, "running": False, "viewers": 1})
        seed = Engine(hub).seed()
        assert seed["dir"] == RUN and seed["history"] == [] and seed["ride"]["state"] == "ready"
        assert ("engine", {"owner": False, "running": True, "viewers": 1}) in events(phone)
        second = Client("tab2", can_run=True)
        hub.join(second)
        assert events(second)[0][1]["owner"] is False                  # one at a time
        assert hub.is_owner("tab1") and not hub.is_owner("tab2") and not hub.is_owner(None)

    def test_the_next_tab_takes_over_mid_ride(self, hub):
        a = Engine(hub)
        a.start_ride(kg=70)
        a.seconds(5)
        b, phone = Client("tab2", can_run=True), Client("phone")
        hub.join(b), hub.join(phone)
        events(b), events(phone)
        hub.leave(a.client)
        seed = next(d["seed"] for n, d in events(b) if n == "engine")
        assert seed["ride"]["state"] == "recording" and len(seed["history"]) == 5
        assert hub.status["state"] == "off" and "control" not in hub.status

    def test_reload_carries_on_the_same_file(self, hub):
        a = Engine(hub)
        a.start_ride()
        a.seconds(5)
        hub.leave(a.client)
        assert hub.status["connected"] is False and hub.recording
        b = Engine(hub, "tab1-reloaded")
        seed = b.seed()
        b.history, b.laps = seed["history"], seed["laps"]
        b.status["ride"] = seed["ride"]
        b.whole_ride()
        b.seconds(3)
        assert [r["t"] for r in rows(hub)] == [str(t) for t in range(8)]

    def test_a_busy_tab_takes_the_ride_back_from_an_idle_one(self, hub):
        idle, busy = Client("new", can_run=True), Client("old", can_run=True)
        hub.join(idle), hub.join(busy)
        assert hub.claim("old") and hub.is_owner("old")
        assert events(idle)[-1] == ("engine", {"owner": False, "running": True, "viewers": 1})
        hub.status = {**hub.status, "connected": True}
        assert not hub.claim("new") and not hub.claim("nobody")


class TestOtherScreens:
    def test_ride_is_relayed_but_not_back_to_the_engine_tab(self, hub):
        e, phone = Engine(hub), Client("phone")
        hub.join(phone)
        events(e.client), events(phone)
        e.start_ride()
        e.seconds(1)
        hub.push([["live", {"power_w": 210}], ["laps", [0, 1]]])
        assert [n for n, _ in events(phone)] == ["status", "init", "sample", "live", "laps"]
        assert events(e.client) == []

    def test_phone_gets_fewer_live_numbers(self, hub):
        phone = Client("phone", gap=0.5)
        hub.join(phone)
        events(phone)
        for _ in range(5):
            hub.broadcast("live", {"power_w": 1})
        assert len(events(phone)) == 1

    def test_buttons_are_done_by_the_engine_tab(self, hub):
        async def go():
            assert await hub.command("/lap") is None                     # no tab runs the ride
            e = Engine(hub)
            events(e.client)
            for ok in (True, False):
                task = asyncio.create_task(hub.command("/lap", timeout=1))
                await asyncio.sleep(0)
                ((name, cmd),) = events(e.client)
                assert name == "command" and cmd["path"] == "/lap"
                hub.push([["reply", {"id": cmd["id"], "ok": ok}]])
                assert await task is ok
            assert await hub.command("/lap", timeout=0.01) is None       # it didn't answer
            task = asyncio.create_task(hub.command("/lap", timeout=1))
            await asyncio.sleep(0)
            hub.leave(e.client)                                           # closed while asked
            assert await task is False
        asyncio.run(go())


class TestNothingIsLost:
    def test_a_second_sent_twice_counts_once_and_a_gap_asks_for_the_ride(self, hub):
        e = Engine(hub)
        e.start_ride()
        e.seconds(3)
        hub.push([["sample", sample(2)]])
        with pytest.raises(Gap):
            hub.push([["sample", sample(9)]])
        e.seconds(7, push=False)
        e.whole_ride()
        assert len(rows(hub)) == 10

    def test_logger_restarted_mid_ride(self, tmp_path):
        """The tab kept recording: the ride goes on in the file it was in, not in the new run's folder."""
        first = new_hub(tmp_path)
        e = Engine(first)
        e.start_ride(kg=70)
        e.seconds(5)
        first.files.close()
        hub = new_hub(tmp_path, "x2max_20260301_091000")
        e.hub, e.client = hub, Client("tab1", can_run=True)
        hub.join(e.client)
        e.seconds(4, push=False)
        e.whole_ride()
        e.seconds(1)
        assert os.path.basename(os.path.dirname(hub.files.csv_path)) == RUN
        assert [r["t"] for r in rows(hub)] == [str(t) for t in range(10)]
        hub.files.close()

    def test_a_ride_started_while_the_logger_was_away(self, hub):
        e = Engine(hub)
        e.start_ride()
        e.seconds(3)
        e.start_ride()
        e.start = e.start.replace(hour=11)
        e.seconds(2)
        old = hub.files.csv_path
        e.status["ride"] = {**e.status["ride"], "n": 3}
        e.history, e.start = [], e.start.replace(hour=12)
        e.seconds(4, push=False)
        e.whole_ride()
        assert len(hub.history) == 4 and len(rows(hub)) == 4 and hub.files.csv_path != old

    def test_stopping_the_logger_lets_the_tab_finish(self, hub):
        async def go():
            e = Engine(hub)
            e.start_ride()
            e.seconds(2)
            events(e.client)
            task = asyncio.create_task(hub.close())
            await asyncio.sleep(0)
            ((_, cmd),) = events(e.client)
            assert cmd["path"] == "/shutdown"
            hub.push([["reply", {"id": cmd["id"], "ok": True}]])
            await task
        asyncio.run(go())

    @pytest.mark.parametrize("bad", [{}, [["nope", 1]], ["status"], [["sample"]], [[1, 2]]])
    def test_nonsense_is_refused(self, hub, bad):
        Engine(hub)
        with pytest.raises(ValueError):
            hub.push(bad)
