"""Claude ride evaluation (coach.py), Garmin rides (garmin_rides.py), .env loading and POST /coach.
No network: Claude and Garmin are fakes."""
import asyncio
import json
import os
import subprocess
import sys
from types import SimpleNamespace

import pytest

import coach as coach_mod
import garmin_rides
from helpers.engine import new_hub
from env import load_env
from helpers.http import request, serve

REVIEW = {"headline": "Solid endurance ride.", "verdict": "good", "went_well": ["Even pacing"],
          "to_improve": ["Drink more"], "load": "Moderate week.", "next_session": "60 min Z2 at 150-170 W."}
RIDE = {"ride": {"start": "2026-11-18T21:30:00Z", "duration_s": 3600, "np_w": 165}, "local_review": {"kind": "Endurance ride"}}


class FakeMessages:
    def __init__(self, text=json.dumps(REVIEW), stop="end_turn"):
        self.text, self.stop, self.calls = text, stop, []

    def create(self, **kw):
        self.calls.append(kw)
        return SimpleNamespace(stop_reason=self.stop, model=kw["model"],
                               content=[SimpleNamespace(type="thinking", thinking=""), SimpleNamespace(type="text", text=self.text)])


def fake_client(**kw):
    m = FakeMessages(**kw)
    return SimpleNamespace(beta=SimpleNamespace(messages=m)), m


class FakeGarmin:
    def __init__(self, rows=None, err=None, configured=True):
        self.rows, self.err, self._configured = rows or [], err, configured

    def configured(self):
        return self._configured

    def context(self):
        if self.err:
            raise garmin_rides.GarminError(self.err)
        return {"activities": self.rows, "sleep": [{"calendarDate": "2026-11-18", "sleepScore": 81}], "hrv": []}


def row(date, name="Ride", tss=60):
    return {"date": date, "name": name, "type": "virtual_ride", "cycling": True, "tss": tss}


# ---------------------------------------------------------------- .env
def test_load_env_reads_keys_and_keeps_existing(tmp_path, monkeypatch):
    f = tmp_path / ".env"
    f.write_text('# keys\nANTHROPIC_API_KEY="sk-test"\nexport GARMIN_EMAIL=me@example.com  # mine\nGARMIN_PASSWORD=\'p#ss\'\nJUNK\n')
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.delenv("GARMIN_PASSWORD", raising=False)
    monkeypatch.setenv("GARMIN_EMAIL", "already@set")
    assert load_env(str(f)) == ["ANTHROPIC_API_KEY", "GARMIN_EMAIL", "GARMIN_PASSWORD"]
    assert os.environ["ANTHROPIC_API_KEY"] == "sk-test"
    assert os.environ["GARMIN_EMAIL"] == "already@set"        # the environment wins
    assert os.environ["GARMIN_PASSWORD"] == "p#ss"


def test_load_env_missing_file(tmp_path):
    assert load_env(str(tmp_path / "nope")) == []


def test_env_example_has_every_key_and_leaves_the_features_off(monkeypatch):
    from paths import ROOT
    for key in ("ANTHROPIC_API_KEY", "GARMIN_API_KEY"):
        monkeypatch.setenv(key, "x")                           # so monkeypatch puts it back afterwards
        monkeypatch.delenv(key)
    assert load_env(os.path.join(ROOT, ".env.example")) == ["ANTHROPIC_API_KEY", "GARMIN_API_KEY"]
    assert coach_mod.Coach().status() == {"claude": False, "garmin": False, "model": coach_mod.MODEL}


# ---------------------------------------------------------------- Coach
def test_evaluate_sends_ride_and_recent_rides_and_reads_the_review():
    client, msgs = fake_client()
    c = coach_mod.Coach(garmin=FakeGarmin([row("2026-11-17 18:00:00", "Tempo")]), client=client)
    out = c.evaluate(RIDE)
    assert out["review"] == REVIEW and out["garmin_note"] is None
    kw = msgs.calls[0]
    assert kw["model"] == "claude-opus-5-5"
    assert kw["output_config"]["format"]["schema"]["required"][0] == "headline"
    assert kw["fallbacks"] == "default" and "server-side-fallback-2026-07-01" in kw["betas"]
    sent = json.loads(kw["messages"][0]["content"])
    assert sent["ride"]["np_w"] == 165 and sent["garmin"]["activities"][0]["name"] == "Tempo"
    assert sent["garmin"]["sleep"][0]["sleepScore"] == 81
    assert out["recent"][0]["name"] == "Tempo"


def test_the_training_log_goes_to_claude_when_sent():
    client, msgs = fake_client()
    log = {"today": {"fitness": 48, "fatigue": 61, "form": -9, "band": "neutral"},
           "rides": [{"date": "2026-11-17T18:00:00Z", "name": "Indoor ride", "minutes": 60, "tss": 80, "how": "saved"}]}
    coach_mod.Coach(garmin=FakeGarmin([]), client=client).evaluate({**RIDE, "training_log": log})
    assert json.loads(msgs.calls[0]["messages"][0]["content"])["training_log"] == log
    assert "training_log" in msgs.calls[0]["system"]
    coach_mod.Coach(garmin=FakeGarmin([]), client=client).evaluate({**RIDE, "training_log": "junk"})
    assert json.loads(msgs.calls[1]["messages"][0]["content"])["training_log"] is None


def test_the_same_ride_on_garmin_is_not_counted_twice():
    from datetime import datetime, timedelta
    local = (datetime.fromisoformat("2026-11-18T21:30:00+00:00").astimezone() + timedelta(minutes=2))
    rows = [row(local.strftime("%Y-%m-%d %H:%M:%S"), "This ride"), row("2026-11-10 18:00:00", "Older")]
    c = coach_mod.Coach(garmin=FakeGarmin(rows), client=fake_client()[0])
    assert [r["name"] for r in c.garmin_context("2026-11-18T21:30:00Z")[0]["activities"]] == ["Older"]


def test_garmin_trouble_still_gives_a_review():
    client, msgs = fake_client()
    out = coach_mod.Coach(garmin=FakeGarmin(err="Garmin login failed: nope"), client=client).evaluate(RIDE)
    assert out["review"]["verdict"] == "good"
    assert out["garmin_note"] == "Garmin login failed: nope"
    assert json.loads(msgs.calls[0]["messages"][0]["content"])["garmin"]["activities"] == []


def test_no_garmin_set_up():
    out = coach_mod.Coach(garmin=FakeGarmin(configured=False), client=fake_client()[0]).evaluate(RIDE)
    assert out["garmin_note"] == "Garmin not set up"


@pytest.mark.parametrize("stop,text,msg", [
    ("refusal", "", "declined"),
    ("max_tokens", "{", "cut short"),
    ("end_turn", "not json", "couldn't be read"),
])
def test_bad_answers_say_what_happened(stop, text, msg):
    c = coach_mod.Coach(garmin=FakeGarmin(configured=False), client=fake_client(text=text, stop=stop)[0])
    with pytest.raises(coach_mod.CoachError, match=msg):
        c.evaluate(RIDE)


def test_no_api_key(monkeypatch):
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    c = coach_mod.Coach(garmin=FakeGarmin(configured=False))
    assert c.status()["claude"] is False
    with pytest.raises(coach_mod.CoachError, match="ANTHROPIC_API_KEY"):
        c.evaluate(RIDE)


def test_no_ride():
    with pytest.raises(coach_mod.CoachError, match="No ride"):
        coach_mod.Coach(garmin=FakeGarmin(), client=fake_client()[0]).evaluate({"foo": 1})


# ---------------------------------------------------------------- plan()
def plan_day(date, name="Sweet spot"):
    return {"date": date, "effort": "moderate", "name": name, "why": "You are fresh.", "blocks": []}


PLAN = {"readiness": "normal", "headline": "One hard day.", "health": "Form is neutral.", "advice": "Sleep well.",
        "days": [plan_day("2026-12-25"), plan_day("2026-12-26", "Rest")]}
ASK = {"days": [{"date": "2026-12-25", "can_ride": True}, {"date": "2026-12-26", "can_ride": False}],
       "request": {"minutes": 60, "goal": "Raise my FTP", "note": "heavy legs"}, "rider": {"ftp_w": 200},
       "training_log": {"today": {"form": -4}, "weeks": [], "rides": []}}


def test_plan_sends_the_health_data_and_reads_the_plan():
    client, msgs = fake_client(text=json.dumps(PLAN))
    out = coach_mod.Coach(garmin=FakeGarmin([row("2026-12-24 18:00:00", "Tempo")]), client=client).plan(ASK)
    assert out["plan"] == PLAN and out["used"] == {"activities": 1, "sleep": 1, "hrv": 0} and out["garmin_note"] is None
    kw = msgs.calls[0]
    assert kw["system"] == coach_mod.PLAN_SYSTEM and kw["output_config"]["format"]["schema"] == coach_mod.PLAN_SCHEMA
    assert kw["fallbacks"] == "default"
    sent = json.loads(kw["messages"][0]["content"])
    assert sent["garmin"]["sleep"][0]["sleepScore"] == 81 and sent["request"]["note"] == "heavy legs"
    assert sent["days"] == ASK["days"] and sent["training_log"] == ASK["training_log"] and sent["now"]


def test_plan_keeps_only_the_days_asked_for_once_and_in_order():
    days = [plan_day("2026-12-26", "Rest"), plan_day("2026-12-25", "First"), plan_day("2026-12-25", "Again"), plan_day("2027-01-01")]
    out = coach_mod.Coach(garmin=FakeGarmin(), client=fake_client(text=json.dumps({**PLAN, "days": days}))[0]).plan(ASK)
    assert [(d["date"], d["name"]) for d in out["plan"]["days"]] == [("2026-12-25", "First"), ("2026-12-26", "Rest")]


def test_plan_for_other_days_only_is_no_plan():
    client = fake_client(text=json.dumps({**PLAN, "days": [plan_day("2027-01-01")]}))[0]
    with pytest.raises(coach_mod.CoachError, match="couldn't be read"):
        coach_mod.Coach(garmin=FakeGarmin(), client=client).plan(ASK)


def test_plan_without_garmin_says_so():
    out = coach_mod.Coach(garmin=FakeGarmin(configured=False), client=fake_client(text=json.dumps(PLAN))[0]).plan(ASK)
    assert out["garmin_note"] == "Garmin not set up" and out["used"] == {"activities": 0, "sleep": 0, "hrv": 0}


@pytest.mark.parametrize("payload", [None, {}, {"days": []}, {"days": "today"}, {"days": [{"date": "tomorrow"}]}, {"days": [None]},
                                     {"days": [{"date": "2026-12-25"}] * 2}, {"days": [{"date": f"2026-12-{d}"} for d in range(10, 18)]}])
def test_plan_needs_one_to_seven_days(payload):
    client, msgs = fake_client(text=json.dumps(PLAN))
    with pytest.raises(coach_mod.CoachError, match="No days"):
        coach_mod.Coach(garmin=FakeGarmin(), client=client).plan(payload)
    assert not msgs.calls                                       # nothing sent, nothing paid


def test_plan_declined():
    with pytest.raises(coach_mod.CoachError, match="declined to plan"):
        coach_mod.Coach(garmin=FakeGarmin(), client=fake_client(stop="refusal")[0]).plan(ASK)


def test_plan_schema_is_one_the_api_accepts():
    """Structured outputs: every object closed with all its fields required, no numeric limits."""
    def walk(node):
        assert not {"minimum", "maximum", "minItems", "maxItems", "maxLength"} & set(node)
        if node["type"] == "object":
            assert node["additionalProperties"] is False and node["required"] == list(node["properties"])
            for child in node["properties"].values():
                walk(child)
        elif node["type"] == "array":
            walk(node["items"])
    walk(coach_mod.PLAN_SCHEMA)


# ---------------------------------------------------------------- Garmin rows
def test_activity_row_plain_units():
    r = garmin_rides.activity_row({"activityName": "Zwift", "startTimeLocal": "2026-11-18 18:30:00",
                                   "activityType": {"typeKey": "virtual_ride"}, "movingDuration": 3600.0,
                                   "distance": 30500.0, "avgPower": 180.4, "normPower": 190.6,
                                   "trainingStressScore": 72.3, "intensityFactor": 0.794, "averageHR": 140.2})
    assert r == {**r, "cycling": True, "duration_min": 60, "distance_km": 30.5, "avg_power_w": 180,
                 "np_w": 191, "tss": 72, "if": 0.79, "avg_hr": 140, "max_hr": None}


def test_garmin_needs_the_api_key(monkeypatch):
    monkeypatch.delenv("GARMIN_API_KEY", raising=False)
    assert not garmin_rides.GarminRides().configured()
    monkeypatch.setenv("GARMIN_API_KEY", "key")
    assert garmin_rides.GarminRides().configured()


def test_compact_keeps_plain_fields_of_the_records():
    hrv = {"userProfilePk": 1, "hrvSummaries": [
        {"calendarDate": "2026-11-18", "weeklyAvg": 52, "lastNightAvg": 48, "status": "BALANCED",
         "baseline": {"lowUpper": 45, "balancedLow": 47}, "readings": [{"x": 1}]}]}
    assert garmin_rides.compact(hrv) == [{"calendarDate": "2026-11-18", "weeklyAvg": 52, "lastNightAvg": 48,
                                          "status": "BALANCED", "baseline.lowUpper": 45, "baseline.balancedLow": 47}]
    assert garmin_rides.compact(None) == []


class FakeAuth:
    def __init__(self, bearer_token_cache_file):
        self.cache = bearer_token_cache_file

    def __enter__(self):
        return self

    def __exit__(self, *a):
        pass

    def obtain_token(self, key):
        if key == "expired":
            raise garmin_rides.HttpError(status_code=401, method="POST", url="u", response_text="")
        return SimpleNamespace(access_token="tok", expires_at=0)


class FakeApi:
    calls = []

    def __init__(self, token):
        assert token == "tok"

    def __enter__(self):
        return self

    def __exit__(self, *a):
        pass

    def search_activities(self, **kw):
        FakeApi.calls.append(kw)
        return [{"activityName": "Old", "startTimeLocal": "2026-11-10 18:00:00", "activityType": {"typeKey": "running"}},
                {"activityName": "New", "startTimeLocal": "2026-11-18 18:00:00", "activityType": {"typeKey": "virtual_ride"}}]

    def get_daily_sleep_summaries(self, a, b):
        return [{"calendarDate": "2026-11-18", "sleepScore": 77}]

    def get_daily_hrv_summaries(self, a, b):
        raise garmin_rides.GarminPersonalApiError("no HRV on this watch")


def test_context_from_the_personal_api(monkeypatch, tmp_path):
    monkeypatch.setattr(garmin_rides, "PersonalApiAuthenticator", FakeAuth)
    monkeypatch.setattr(garmin_rides, "GarminPersonalApiClient", FakeApi)
    monkeypatch.setenv("GARMIN_API_KEY", "key")
    ctx = garmin_rides.GarminRides(token_cache=str(tmp_path / "t.json")).context()
    assert [a["name"] for a in ctx["activities"]] == ["New", "Old"]          # newest first
    assert ctx["sleep"] == [{"calendarDate": "2026-11-18", "sleepScore": 77}] and ctx["hrv"] == []
    assert FakeApi.calls[-1]["limit"] == 30


def test_expired_key_says_so(monkeypatch, tmp_path):
    monkeypatch.setattr(garmin_rides, "PersonalApiAuthenticator", FakeAuth)
    monkeypatch.setenv("GARMIN_API_KEY", "expired")
    with pytest.raises(garmin_rides.GarminError, match="expired"):
        garmin_rides.GarminRides(token_cache=str(tmp_path / "t.json")).context()


# ---------------------------------------------------------------- POST /coach
@pytest.fixture
def hub(tmp_path):
    hub = new_hub(tmp_path)
    yield hub
    hub.files.close()


def run(coro):
    return asyncio.run(coro)


def test_post_coach_returns_the_review(hub):
    hub.coach = coach_mod.Coach(garmin=FakeGarmin(configured=False), client=fake_client()[0])

    async def go():
        async with serve(hub) as port:
            return await request(port, "POST", "/coach", {"Content-Type": "application/json"}, json.dumps(RIDE).encode())
    code, hdrs, body = run(go())
    assert code == 200 and hdrs["content-type"] == "application/json"
    assert json.loads(body)["review"]["headline"] == "Solid endurance ride."


def test_post_plan_returns_the_plan_and_shares_the_hourly_limit(hub, monkeypatch):
    monkeypatch.setattr("web_server.COACH_PER_HOUR", 2)
    client, msgs = fake_client(text=json.dumps(PLAN))
    hub.coach = coach_mod.Coach(garmin=FakeGarmin(configured=False), client=client)

    async def go():
        async with serve(hub) as port:
            return [await request(port, "POST", path, body=json.dumps(body).encode())
                    for path, body in (("/coach/plan", ASK), ("/coach", RIDE), ("/coach/plan", ASK))]
    first, _, third = run(go())
    assert first[0] == 200 and json.loads(first[2])["plan"]["headline"] == "One hard day."
    assert third[0] == 429 and "2 questions" in json.loads(third[2])["error"] and len(msgs.calls) == 2


def test_other_websites_cannot_ask_for_a_plan(hub):
    client, msgs = fake_client(text=json.dumps(PLAN))
    hub.coach = coach_mod.Coach(garmin=FakeGarmin(configured=False), client=client)

    async def go():
        async with serve(hub) as port:
            return await request(port, "POST", "/coach/plan", {"Origin": "https://evil.example"}, json.dumps(ASK).encode())
    assert run(go())[0] == 403 and not msgs.calls


def test_post_coach_error_is_json(hub, monkeypatch):
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    hub.coach = coach_mod.Coach(garmin=FakeGarmin(configured=False))

    async def go():
        async with serve(hub) as port:
            return await request(port, "POST", "/coach", body=json.dumps(RIDE).encode())
    code, _, body = run(go())
    assert code == 503 and "ANTHROPIC_API_KEY" in json.loads(body)["error"]


def test_post_coach_needs_a_body(hub):
    hub.coach = coach_mod.Coach(garmin=FakeGarmin(configured=False), client=fake_client()[0])

    async def go():
        async with serve(hub) as port:
            return await request(port, "POST", "/coach")
    assert run(go())[0] == 400


def test_other_websites_cannot_ask_claude(hub):
    client, msgs = fake_client()
    hub.coach = coach_mod.Coach(garmin=FakeGarmin(configured=False), client=client)

    async def go():
        async with serve(hub) as port:
            return await request(port, "POST", "/coach", {"Origin": "https://evil.example"}, json.dumps(RIDE).encode())
    assert run(go())[0] == 403 and not msgs.calls


# ---------------------------------------------------------------- Past rides page: Garmin list + .fit
class RidesApi(FakeApi):
    def search_activities(self, **kw):
        FakeApi.calls.append(kw)
        acts = [{"activityId": 100 + i, "activityName": f"Ride {i}", "startTimeLocal": f"2026-11-{10 + i:02d} 18:00:00",
                 "activityType": {"typeKey": "virtual_ride" if i % 2 else "road_biking"}} for i in range(12)]
        return acts + [{"activityId": 9, "activityName": "Run", "startTimeLocal": "2026-11-30 07:00:00",
                        "activityType": {"typeKey": "running"}}]

    def download_activity(self, activity_id):
        import io
        import zipfile
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr(f"{activity_id}_ACTIVITY.fit", b"\x0e\x10\x00\x00\x00\x00\x00\x00.FITdata")
        return buf.getvalue()


@pytest.fixture
def garmin(monkeypatch, tmp_path):
    monkeypatch.setattr(garmin_rides, "PersonalApiAuthenticator", FakeAuth)
    monkeypatch.setattr(garmin_rides, "GarminPersonalApiClient", RidesApi)
    monkeypatch.setenv("GARMIN_API_KEY", "key")
    return garmin_rides.GarminRides(token_cache=str(tmp_path / "t.json"))


def test_rides_are_the_last_10_bike_rides(garmin):
    rows = garmin.rides(10)
    assert len(rows) == 10 and rows[0]["name"] == "Ride 11" and rows[0]["id"] == 111
    assert all(r["cycling"] for r in rows)                          # the run is left out


def test_fit_comes_out_of_the_zip(garmin):
    assert garmin.fit("111")[8:12] == b".FIT"
    with pytest.raises(ValueError):
        garmin.fit("../etc")


def test_fit_from_zip_without_a_fit():
    import io
    import zipfile
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("notes.txt", "x")
    with pytest.raises(garmin_rides.GarminError, match="no .fit"):
        garmin_rides.fit_from_zip(buf.getvalue())
    with pytest.raises(garmin_rides.GarminError, match="isn't a .fit"):
        garmin_rides.fit_from_zip(b"garbage!!!!!!!")


def test_garmin_endpoints(hub, garmin):
    hub.coach = coach_mod.Coach(garmin=garmin, client=fake_client()[0])

    async def go():
        async with serve(hub) as port:
            return (await request(port, "GET", "/garmin/activity.fit?id=105"),
                    await request(port, "GET", "/garmin/activity.fit?id=abc"))
    (c2, h2, b2), (c3, _, _) = run(go())
    assert c2 == 200 and h2["content-type"] == "application/vnd.ant.fit" and b2[8:12] == b".FIT"
    assert c3 == 400


def test_garmin_rides_without_a_key(hub, monkeypatch):
    monkeypatch.delenv("GARMIN_API_KEY", raising=False)
    hub.coach = coach_mod.Coach(garmin=garmin_rides.GarminRides(), client=fake_client()[0])

    async def go():
        async with serve(hub) as port:
            return await request(port, "GET", "/garmin/activity.fit?id=105")
    code, _, body = run(go())
    assert code == 503 and "GARMIN_API_KEY" in json.loads(body)["error"]


def test_starting_the_logger_does_not_load_the_anthropic_package():
    """It takes half a second: only a review pays for it."""
    logger = os.path.dirname(coach_mod.__file__)
    out = subprocess.run([sys.executable, "-c", "import sys, thinkrider_logger; print('anthropic' in sys.modules)"],
                         cwd=logger, capture_output=True, text=True, check=True).stdout
    assert out.strip() == "False"
