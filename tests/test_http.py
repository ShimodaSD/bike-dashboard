"""The logger's web server: ride buttons, downloads, the event stream, and refusing other websites."""
import asyncio
import csv
import gzip
import json
import time
import zlib

import pytest

import live_state
import web_access
import web_server
from helpers.fit import USER_PROFILE, messages
from helpers.http import next_event, open_events, request, serve


class StubControl:
    def __init__(self):
        self.calls = []

    def set_enabled(self, on):
        self.calls.append(("on", on))

    def set_grade(self, pct):
        self.calls.append(("grade", pct))

    def set_power(self, w):
        self.calls.append(("power", w))

    def set_sim(self, **kw):
        self.calls.append(("sim", kw))

    def to_flat(self, why):
        pass

    def current_grade(self):
        return None


@pytest.fixture
def live(tmp_path):
    lv = live_state.Live(str(tmp_path))
    lv.status["connected"] = True
    lv.control = StubControl()
    yield lv
    lv.close()


def run(live, steps):
    async def go():
        async with serve(live) as port:
            return await steps(port)
    return asyncio.run(go())


class TestOriginProtection:
    """Any website you visit could POST to localhost:8000 (stop the logger, end the ride,
    drive the trainer). The server must only accept POSTs from its own page."""

    @pytest.mark.parametrize("origin", ["https://evil.example", "null", "http://127.0.0.1:1"])
    def test_other_sites_are_refused(self, live, origin):
        async def steps(port):
            for path in ("/start", "/finish", "/quit", "/clear", "/control?on=1", "/devices/scan"):
                code, _, _ = await request(port, "POST", path, {"Origin": origin})
                assert code == 403, path
        live.quit = lambda: pytest.fail("quit ran")
        run(live, steps)
        assert live.status["ride"]["state"] == "ready"
        assert live.control.calls == []

    def test_own_page_and_non_browser_clients_are_accepted(self, live):
        async def steps(port):
            code, _, _ = await request(port, "POST", "/start", {"Origin": f"http://127.0.0.1:{port}"})
            assert code == 200
            code, _, _ = await request(port, "POST", "/lap")             # curl: no Origin
            assert code == 200
        run(live, steps)
        assert live.recording

    def test_dns_rebinding_is_refused(self, live):
        """evil.example resolving to 127.0.0.1: Origin and Host match, but it isn't our page."""
        async def steps(port):
            host = f"evil.example:{port}"
            code, _, _ = await request(port, "POST", "/start", {"Host": host, "Origin": f"http://{host}"})
            assert code == 403
        run(live, steps)
        assert not live.recording

    @pytest.mark.parametrize("host", ["localhost", "192.168.1.20", "mac-mini.local", "[::1]"])
    def test_phone_on_the_wifi_is_accepted(self, live, host):
        async def steps(port):
            h = f"{host}:{port}"
            code, _, _ = await request(port, "POST", "/start", {"Host": h, "Origin": f"http://{h}"})
            assert code == 200
        run(live, steps)

    def test_get_page_works_from_anywhere(self, live):
        async def steps(port):
            code, hdr, body = await request(port, "GET", "/", {"Origin": "https://evil.example"})
            assert code == 200 and hdr["content-type"].startswith("text/html")
            assert b'<div id="root">' in body
        run(live, steps)


class TestRideEndpoints:
    def test_start_lap_finish_download_resume(self, live):
        async def steps(port):
            assert (await request(port, "POST", "/resume"))[0] == 409   # nothing yet
            code, _, body = await request(port, "GET", "/ride.fit")
            assert code == 409 and body == b"no ride recorded yet"
            await request(port, "POST", "/start")
            for _ in range(3):
                live.tick()
            await request(port, "POST", "/lap")
            live.tick()
            code, hdr, body = await request(port, "GET", "/ride.fit")     # ride so far
            assert code == 200 and body[8:12] == b".FIT"
            assert hdr["content-disposition"].startswith('attachment; filename="ride_')
            await request(port, "POST", "/finish")
            code, hdr, saved = await request(port, "GET", "/ride.fit")    # the saved file
            assert saved == open(live.fit_path, "rb").read()
            assert (await request(port, "POST", "/resume"))[0] == 200
            await request(port, "POST", "/clear")
        run(live, steps)
        assert live.laps == [0] and live.history == []

    def test_weight_goes_with_the_ride(self, live):
        """?kg= on Start is saved with the ride: status, every CSV row, the .FIT user profile."""
        async def steps(port):
            assert (await request(port, "POST", "/ride/weight?kg=70"))[0] == 409   # not recording
            await request(port, "POST", "/start?kg=72.46")
            assert live.status["ride"]["kg"] == 72.5
            live.tick()
            assert (await request(port, "POST", "/ride/weight?kg=71"))[0] == 200   # changed mid-ride
            live.tick()
            await request(port, "POST", "/finish")
            assert live.status["ride"]["kg"] == 71
            with open(live.sess_path, newline="") as fh:
                assert [r["weight_kg"] for r in csv.DictReader(fh)] == ["72.5", "71.0"]
            (prof,) = messages(open(live.fit_path, "rb").read(), USER_PROFILE)
            assert prof[4] == 710                                   # 0.1 kg units
            await request(port, "POST", "/clear")
            assert live.status["ride"]["kg"] is None
            for bad in ("", "abc", "nan", "5", "900"):              # missing or implausible: no weight
                await request(port, "POST", f"/start?kg={bad}")
                assert live.status["ride"]["kg"] is None, bad
                await request(port, "POST", "/clear")
        run(live, steps)

    def test_pause_and_continue(self, live):
        async def steps(port):
            assert (await request(port, "POST", "/pause?on=1"))[0] == 409   # not recording
            await request(port, "POST", "/start")
            live.tick()
            assert (await request(port, "POST", "/pause?on=1"))[0] == 200
            live.tick()
            assert len(live.history) == 1 and live.status["ride"]["paused"]
            assert (await request(port, "POST", "/pause?on=0"))[0] == 200
            live.tick()
            assert len(live.history) == 2 and not live.status["ride"]["paused"]
        run(live, steps)

    def test_unknown_and_wrong_method(self, live):
        async def steps(port):
            assert (await request(port, "GET", "/start"))[0] == 404
            assert (await request(port, "GET", "/nope"))[0] == 404
            assert (await request(port, "POST", "/quit"))[0] == 404     # no quit handler set
        run(live, steps)
        assert not live.recording


class TestControlEndpoint:
    def test_valid_commands(self, live):
        async def steps(port):
            for path in ("/control?on=1", "/control/grade?pct=6.5", "/control/power?w=210", "/control?on=0",
                         "/control/sim?difficulty=50", "/control/sim?crr=0.005&cw=0.4"):
                assert (await request(port, "POST", path))[0] == 200, path
        run(live, steps)
        assert live.control.calls == [("on", True), ("grade", 6.5), ("power", 210.0), ("on", False),
                                      ("sim", {"difficulty": 50.0}), ("sim", {"crr": 0.005, "cw": 0.4})]

    @pytest.mark.parametrize("path", ["/control", "/control?on=yes", "/control/grade", "/control/grade?pct=steep",
                                      "/control/grade?pct=nan", "/control/grade?pct=inf",
                                      "/control/power?w=-inf", "/control/power?w=NaN", "/control/other",
                                      "/control/sim", "/control/sim?difficulty=nan", "/control/sim?weight=80",
                                      "/control/sim?difficulty=50&grade=3"])
    def test_bad_commands(self, live, path):
        async def steps(port):
            assert (await request(port, "POST", path))[0] == 400
        run(live, steps)
        assert live.control.calls == []


class TestDevicesEndpoint:
    def test_bad_requests(self, live):
        live.devices = object()
        async def steps(port):
            for path in ("/devices/use?role=trainer", "/devices/use?role=kettle&address=A",
                         "/devices/use?role=hr&address=" + "A" * 201, "/devices/explode?role=hr"):
                assert (await request(port, "POST", path))[0] == 400, path
        run(live, steps)


class TestGzip:
    def test_page_and_json_are_gzipped_for_browsers_that_ask(self, live, tmp_path, monkeypatch):
        page = tmp_path / "dashboard.html"
        page.write_bytes(b"<!DOCTYPE html>" + b"<p>ride</p>" * 500)
        monkeypatch.setattr(web_server, "HTML_PATH", str(page))
        monkeypatch.setattr(web_server, "_page", {"key": None})          # its own cache, dropped after

        async def steps(port):
            code, h, body = await request(port, "GET", "/", {"Accept-Encoding": "gzip, deflate, br"})
            assert code == 200 and h["content-encoding"] == "gzip" and h["vary"] == "Accept-Encoding"
            assert gzip.decompress(body) == page.read_bytes() and int(h["content-length"]) == len(body)
            code, h, body = await request(port, "GET", "/")                 # no Accept-Encoding: plain
            assert "content-encoding" not in h and body == page.read_bytes()
            page.write_bytes(b"<!DOCTYPE html>" + b"<p>rebuilt</p>" * 500)  # pnpm build: served at once
            _, _, body = await request(port, "GET", "/", {"Accept-Encoding": "gzip"})
            assert b"rebuilt" in gzip.decompress(body)
            _, h, _ = await request(port, "GET", "/nope", {"Accept-Encoding": "gzip"})
            assert "content-encoding" not in h                               # tiny answers stay plain
        run(live, steps)

    def test_event_stream_is_one_gzip_stream_flushed_per_event(self, live):
        async def steps(port):
            reader, writer = await asyncio.open_connection("127.0.0.1", port)
            writer.write(f"GET /events HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAccept-Encoding: gzip\r\n\r\n".encode())
            head = await reader.readuntil(b"\r\n\r\n")
            assert b"Content-Encoding: gzip" in head
            d = zlib.decompressobj(31)
            text = ""
            while "event: init" not in text:
                text += d.decompress(await asyncio.wait_for(reader.read(65536), 2)).decode()
            live.update({"power_w": 222})
            while '"power_w": 222' not in text:                              # arrives without waiting for more
                text += d.decompress(await asyncio.wait_for(reader.read(65536), 2)).decode()
            writer.close()
        run(live, steps)


class TestEventStream:
    def test_init_then_live_updates(self, live):
        async def steps(port):
            r, w = await open_events(port)
            name, data = await next_event(r)
            assert name == "init" and json.loads(data)["status"]["connected"] is True
            await asyncio.sleep(0.05)
            live.update({"power_w": 222, "cadence_rpm": 91})
            name, data = await next_event(r)
            assert name == "live" and json.loads(data)["power_w"] == 222
            live.start_ride()
            assert (await next_event(r))[0] == "init"                  # Start resets the page
            live.tick()
            name, data = await next_event(r)
            while name == "live":
                name, data = await next_event(r)
            assert name == "sample" and json.loads(data)["t"] == 0
            w.close()
            for _ in range(3):                                         # a closed tab is dropped on
                live.broadcast("status", {})                           # the next write that fails
                await asyncio.sleep(0.05)
            assert live.clients == set()
        run(live, steps)

    def test_phone_rate_is_capped(self, live):
        async def steps(port):
            r, w = await open_events(port, "?live=2")
            await next_event(r)
            await asyncio.sleep(0.05)
            (q,) = live.clients
            assert q.live_gap == 0.5
            w.close()
        run(live, steps)

    def test_bad_rate_falls_back_to_unlimited(self, live):
        async def steps(port):
            r, w = await open_events(port, "?live=fast")
            await next_event(r)
            await asyncio.sleep(0.05)
            (q,) = live.clients
            assert q.live_gap == 0
            w.close()
        run(live, steps)


class TestReadsNeedThisComputersName:
    """DNS rebinding: a page on evil.example that resolves to 127.0.0.1 is same-origin with the
    logger, so it could read the ride, the training log and Garmin data. Reads are refused too."""

    @pytest.mark.parametrize("path", ["/events", "/ride.fit", "/log", "/garmin/rides", "/"])
    def test_foreign_host_cannot_read(self, live, path):
        async def steps(port):
            code, _, body = await request(port, "GET", path, {"Host": f"evil.example:{port}"})
            assert code == 403 and body == b"", path
        run(live, steps)


TOKEN = "k" * 24


@pytest.fixture
def phone(live, monkeypatch):
    """--phone: the request comes from another device on the Wi-Fi."""
    live.token = TOKEN
    monkeypatch.setattr(web_server, "peer_is_loopback", lambda _w: False)
    return live


class TestPhoneKey:
    def test_other_devices_need_the_key(self, phone):
        phone.quit = lambda: pytest.fail("quit ran")
        async def steps(port):
            for method, path in (("GET", "/"), ("GET", "/events"), ("GET", "/log"),
                                 ("POST", "/quit"), ("POST", "/control/power?w=1000"),
                                 ("POST", f"/start?k={'x' * 24}")):
                assert (await request(port, method, path))[0] == 401, path
        run(phone, steps)
        assert phone.control.calls == [] and not phone.recording

    def test_link_sets_the_cookie_and_drops_the_key_from_the_address(self, phone):
        async def steps(port):
            code, hdr, _ = await request(port, "GET", f"/?k={TOKEN}")
            assert code == 303 and hdr["location"] == "/"
            assert hdr["set-cookie"].startswith(f"x2max_k={TOKEN};") and "HttpOnly" in hdr["set-cookie"]
            jar = {"Cookie": f"other=1; x2max_k={TOKEN}"}
            code, hdr, body = await request(port, "GET", "/", jar)
            assert code == 200 and b'<div id="root">' in body
            assert (await request(port, "POST", "/start", jar))[0] == 200
            assert (await request(port, "POST", "/lap", {"Cookie": "x2max_k=wrong"}))[0] == 401
        run(phone, steps)
        assert phone.recording

    def test_this_computer_needs_no_key(self, live):
        live.token = TOKEN                                   # real peer check: the test connects from 127.0.0.1
        async def steps(port):
            assert (await request(port, "POST", "/start"))[0] == 200
        run(live, steps)

    def test_key_is_kept_between_starts_and_private(self, tmp_path):
        path = tmp_path / "config" / "phone_token"
        tok = web_access.phone_token(str(path))
        assert len(tok) >= 16 and web_access.phone_token(str(path)) == tok
        assert path.stat().st_mode & 0o077 == 0


class TestLimits:
    def test_too_many_headers(self, live):
        async def steps(port):
            hdrs = {f"X-Junk-{i}": "1" for i in range(web_server.MAX_HEADERS + 5)}
            assert (await request(port, "GET", "/log", hdrs))[0] == 431
        run(live, steps)

    def test_too_many_event_streams(self, live, monkeypatch):
        monkeypatch.setattr(web_server, "MAX_CLIENTS", 2)
        async def steps(port):
            open_ = [await open_events(port) for _ in range(2)]
            await asyncio.sleep(0.05)
            code, _, _ = await request(port, "GET", "/events")
            for _, w in open_:
                w.close()
            return code
        assert run(live, steps) == 503

    def test_ask_claude_is_rate_limited(self, live, monkeypatch):
        class SlowCoach:
            def evaluate(self, payload):
                import time as t
                t.sleep(0.3)
                return {"review": {}}
        live.coach = SlowCoach()
        body = json.dumps({"ride": {}}).encode()
        async def steps(port):
            first = asyncio.create_task(request(port, "POST", "/coach", body=body))
            await asyncio.sleep(0.1)
            busy = await request(port, "POST", "/coach", body=body)
            assert (await first)[0] == 200
            assert busy[0] == 429 and b"already" in busy[2]
            live.coach_calls = [time.monotonic()] * web_server.COACH_PER_HOUR
            code, _, b = await request(port, "POST", "/coach", body=body)
            assert code == 429 and b"last hour" in b
        run(live, steps)
