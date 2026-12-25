"""The logger's web server: the page, buttons for the engine tab, its pushes, the event stream, and
refusing other websites and devices without the key."""
import asyncio
import gzip
import json
import time
import zlib

import pytest

import web_access
import web_server
from helpers.engine import FIT, Engine, new_hub, sample
from helpers.http import next_event, open_events, request, serve


class Tab(Engine):
    """The engine tab, answering every command with `answer`."""

    def __init__(self, hub, answer=True):
        super().__init__(hub)
        self.answer, self.asked = answer, []
        put = self.client.queue.put_nowait

        def on_event(msg):
            if msg.startswith(b"event: command"):
                cmd = json.loads(msg.split(b"data: ", 1)[1])
                self.asked.append((cmd["path"], cmd["body"]))
                hub.push([["reply", {"id": cmd["id"], "ok": self.answer}]])
            else:
                put(msg)
        self.client.queue.put_nowait = on_event


@pytest.fixture
def hub(tmp_path):
    h = new_hub(tmp_path)
    yield h
    h.files.close()


@pytest.fixture
def tab(hub):
    return Tab(hub)


def run(hub, steps):
    async def go():
        async with serve(hub) as port:
            return await steps(port)
    return asyncio.run(go())


class TestOriginProtection:
    """Any website you visit could POST to localhost:8000 (stop the logger, end the ride,
    drive the trainer). The server must only accept POSTs from its own page."""

    @pytest.mark.parametrize("origin", ["https://evil.example", "null", "http://127.0.0.1:1"])
    def test_other_sites_are_refused(self, hub, tab, origin):
        async def steps(port):
            for path in ("/start", "/finish", "/quit", "/clear", "/control?on=1", "/devices/off?role=hr"):
                code, _, _ = await request(port, "POST", path, {"Origin": origin})
                assert code == 403, path
        hub.quit = lambda: pytest.fail("quit ran")
        run(hub, steps)
        assert tab.asked == []

    def test_own_page_and_non_browser_clients_are_accepted(self, hub, tab):
        async def steps(port):
            code, _, _ = await request(port, "POST", "/start", {"Origin": f"http://127.0.0.1:{port}"})
            assert code == 200
            code, _, _ = await request(port, "POST", "/lap")             # curl: no Origin
            assert code == 200
        run(hub, steps)
        assert [p for p, _ in tab.asked] == ["/start", "/lap"]

    def test_dns_rebinding_is_refused(self, hub, tab):
        """evil.example resolving to 127.0.0.1: Origin and Host match, but it isn't our page."""
        async def steps(port):
            host = f"evil.example:{port}"
            code, _, _ = await request(port, "POST", "/start", {"Host": host, "Origin": f"http://{host}"})
            assert code == 403
        run(hub, steps)
        assert tab.asked == []

    @pytest.mark.parametrize("host", ["localhost", "192.168.1.20", "[::1]"])
    def test_this_computers_browser_is_accepted(self, hub, tab, host):
        async def steps(port):
            h = f"{host}:{port}"
            code, _, _ = await request(port, "POST", "/start", {"Host": h, "Origin": f"http://{h}"})
            assert code == 200
        run(hub, steps)

    @pytest.mark.parametrize("name", ["evil.local", "this-mac", "this-mac.local"])
    def test_names_the_wifi_can_hand_out_are_refused_on_this_computer(self, hub, tab, monkeypatch, name):
        """Its own browser needs no key, and anyone on the Wi-Fi can answer for evil.local or, over DHCP,
        name this computer: then rebind that name to 127.0.0.1."""
        monkeypatch.setattr(web_access.socket, "gethostname", lambda: "this-mac")
        hub.token = TOKEN

        async def steps(port):
            h = f"{name}:{port}"
            for method, path in (("POST", "/start"), ("POST", "/control/power?w=1000"), ("GET", "/log"), ("GET", "/")):
                assert (await request(port, method, path, {"Host": h, "Origin": f"http://{h}"}))[0] == 403, path
        run(hub, steps)
        assert tab.asked == []

    @pytest.mark.parametrize("site", ["cross-site", "same-site"])
    def test_other_sites_cannot_make_the_browser_read(self, hub, site):
        """<img src="http://localhost:8000/log/garmin?refresh=1"> on any website would call Garmin, and one
        of /events?engine=1 would be the engine tab, so the real one couldn't run the ride."""
        async def steps(port):
            hdr = {"Sec-Fetch-Site": site, "Sec-Fetch-Mode": "no-cors"}
            for path in ("/log/garmin?refresh=1", "/garmin/activity.fit?id=1", "/ride.fit", "/events?id=x&engine=1&bt=1"):
                assert (await request(port, "GET", path, hdr))[0] == 403, path
            assert hub.owner is None
            assert (await request(port, "GET", "/", hdr))[0] == 200            # a link to the dashboard
            for own in ("same-origin", "none"):
                assert (await request(port, "GET", "/ride.fit", {"Sec-Fetch-Site": own}))[0] == 409
        run(hub, steps)

    def test_no_site_can_frame_the_dashboard(self, hub):
        async def steps(port):
            for path, host in (("/", None), ("/nope", None), ("/", "evil.example")):
                _, hdr, _ = await request(port, "GET", path, {"Host": host} if host else {})
                assert hdr["x-frame-options"] == "DENY" and "frame-ancestors 'none'" in hdr["content-security-policy"]
                assert hdr["x-content-type-options"] == "nosniff"
        run(hub, steps)

    def test_get_page_works_from_anywhere(self, hub, tab):
        async def steps(port):
            code, hdr, body = await request(port, "GET", "/", {"Origin": "https://evil.example"})
            assert code == 200 and hdr["content-type"].startswith("text/html")
            assert b'<div id="root">' in body
        run(hub, steps)


class TestButtons:
    """A press on a phone or a second tab goes to the engine tab, query and body included."""

    def test_passed_on_with_the_answer(self, hub, tab):
        async def steps(port):
            for path in ("/start?kg=72.5&ftp=250", "/lap", "/pause?on=1", "/control/grade?pct=6.5", "/devices/off?role=hr",
                         "/ftp-test/delete?id=a", "/finish", "/resume", "/clear"):
                assert (await request(port, "POST", path))[0] == 200, path
                assert tab.asked[-1][0] == path
            tab.answer = False
            assert (await request(port, "POST", "/resume"))[0] == 409
        run(hub, steps)

    def test_nobody_runs_the_ride(self, hub):
        async def steps(port):
            code, _, body = await request(port, "POST", "/start")
            assert code == 503 and b"no dashboard" in body
        run(hub, steps)

    def test_workout_is_checked_first(self, hub, tab):
        wo = {"name": "W", "segs": [{"dur": 60, "lo": 1, "hi": 1, "extra": 1}]}

        async def steps(port):
            assert (await request(port, "POST", "/workout", body=json.dumps(wo).encode()))[0] == 200
            sent = json.loads(tab.asked[-1][1])
            assert sent["total"] == 60 and "extra" not in sent["segs"][0]
            assert (await request(port, "POST", "/workout"))[0] == 200 and tab.asked[-1] == ("/workout", "")
            for bad in (b"not json", b"[]", b'{"segs": []}'):
                assert (await request(port, "POST", "/workout", body=bad))[0] == 400
        run(hub, steps)
        assert len(tab.asked) == 2

    def test_unknown_and_wrong_method(self, hub, tab):
        async def steps(port):
            for method, path in (("GET", "/start"), ("GET", "/nope"), ("POST", "/shutdown"), ("POST", "/control/other"),
                                 ("GET", "/engine/push?id=tab1"), ("POST", "/quit")):      # no quit handler set
                assert (await request(port, method, path))[0] == 404, path
        run(hub, steps)
        assert tab.asked == []


class TestEngineTab:
    def test_push_and_fit_land_on_disk(self, hub, tab):
        tab.start_ride()
        name = "ride_20260301_090000.fit"

        async def steps(port):
            async def post(path, data):
                return (await request(port, "POST", path, body=data if isinstance(data, bytes) else json.dumps(data).encode()))[0]
            assert await post("/engine/push?id=tab1", [["sample", sample(0)], ["sample", sample(1)]]) == 200
            assert (await request(port, "GET", "/ride.fit"))[0] == 409                      # not finished
            assert await post("/engine/push?id=tab1", [["sample", sample(9)]]) == 409      # a gap
            for bad in (b"not json", b"{}", b'[["sample", {}]]', b'[["status", {}]]', b'[["save", {"key": "x", "value": 1}]]'):
                assert await post("/engine/push?id=tab1", bad) == 400, bad
            ride = {**tab.status["ride"], "state": "finished", "fit": name}
            assert await post("/engine/push?id=tab1", [["status", {**tab.status, "ride": ride}]]) == 200
            assert await post(f"/engine/fit?id=tab1&name={name}", FIT) == 200
            assert await post("/engine/fit?id=tab1&name=../../x.fit", FIT) == 400
            code, hdr, body = await request(port, "GET", "/ride.fit")
            assert code == 200 and body == FIT and hdr["content-disposition"] == f'attachment; filename="{name}"'
        run(hub, steps)
        assert len(hub.history) == 2

    def test_only_the_engine_tab_on_this_computer(self, hub, tab, monkeypatch):
        async def steps(port):
            for path in ("/engine/push", "/engine/push?id=other", "/engine/fit?id=other&name=x"):
                assert (await request(port, "POST", path, body=b"[]"))[0] == 403, path
            assert (await request(port, "POST", "/engine/push?id=tab1", {"Origin": "https://evil.example"}, b"[]"))[0] == 403
            assert (await request(port, "POST", "/engine/claim?id=other"))[0] == 409
            monkeypatch.setattr(web_server, "peer_is_loopback", lambda _w: False)          # a phone that guessed the id
            assert (await request(port, "POST", "/engine/push?id=tab1", body=b"[]"))[0] == 403
            assert (await request(port, "POST", "/engine/claim?id=tab1"))[0] == 409
        run(hub, steps)

    @pytest.mark.parametrize("query,local,demo,runs", [
        ("?id=a&engine=1&bt=1", True, False, True), ("?id=a&engine=1&bt=0", True, False, False),   # Safari
        ("?id=a&engine=1&bt=0", True, True, True), ("?id=a&engine=1&bt=1", False, False, False),   # demo; phone
        ("?engine=1&bt=1", True, False, False), ("", True, False, False)])
    def test_who_may_run_the_ride(self, hub, monkeypatch, query, local, demo, runs):
        hub.demo = demo
        monkeypatch.setattr(web_server, "peer_is_loopback", lambda _w: local)

        async def steps(port):
            r, w = await open_events(port, query)
            name, data = await next_event(r)
            assert name == "engine" and json.loads(data)["owner"] is runs
            w.close()
            await asyncio.sleep(0.05)
            assert hub.owner is None and hub.clients == []           # closed: noticed at once
        run(hub, steps)

    def test_disk_trouble_is_not_a_success(self, hub, tab, monkeypatch):
        tab.start_ride()

        def full(*_):
            raise OSError("No space left on device")
        monkeypatch.setattr(hub.files, "sync", full)

        async def steps(port):
            assert (await request(port, "POST", "/engine/push?id=tab1", body=json.dumps([["sample", sample(0)]]).encode()))[0] == 507
        run(hub, steps)


class TestGzip:
    def test_page_and_json_are_gzipped_for_browsers_that_ask(self, hub, tmp_path, monkeypatch):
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
        run(hub, steps)

    def test_event_stream_is_one_gzip_stream_flushed_per_event(self, hub):
        async def steps(port):
            reader, writer = await asyncio.open_connection("127.0.0.1", port)
            writer.write(f"GET /events HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAccept-Encoding: gzip\r\n\r\n".encode())
            head = await reader.readuntil(b"\r\n\r\n")
            assert b"Content-Encoding: gzip" in head
            d = zlib.decompressobj(31)
            text = ""
            while "event: init" not in text:
                text += d.decompress(await asyncio.wait_for(reader.read(65536), 2)).decode()
            hub.broadcast("live", {"power_w": 222})
            while '"power_w": 222' not in text:                              # arrives without waiting for more
                text += d.decompress(await asyncio.wait_for(reader.read(65536), 2)).decode()
            writer.close()
        run(hub, steps)


class TestEventStream:
    def test_ride_so_far_then_updates(self, hub, tab):
        tab.start_ride()
        tab.seconds(2)

        async def steps(port):
            r, w = await open_events(port)
            assert (await next_event(r))[0] == "engine"
            name, data = await next_event(r)
            assert name == "init" and len(json.loads(data)["history"]) == 2
            tab.seconds(1)
            name, data = await next_event(r)
            assert name == "sample" and json.loads(data)["t"] == 2
            w.close()
            await asyncio.sleep(0.05)
            assert hub.clients == [tab.client]
        run(hub, steps)

    @pytest.mark.parametrize("query,gap", [("?live=2", 0.5), ("?live=fast", 0), ("", 0)])
    def test_phone_rate(self, hub, query, gap):
        async def steps(port):
            r, w = await open_events(port, query)
            await next_event(r)
            assert hub.clients[0].gap == gap
            w.close()
        run(hub, steps)


class TestReadsNeedThisComputersName:
    """DNS rebinding: a page on evil.example that resolves to 127.0.0.1 is same-origin with the
    logger, so it could read the ride, the training log and Garmin data. Reads are refused too."""

    @pytest.mark.parametrize("path", ["/events", "/ride.fit", "/log", "/garmin/rides", "/"])
    def test_foreign_host_cannot_read(self, hub, path):
        async def steps(port):
            code, _, body = await request(port, "GET", path, {"Host": f"evil.example:{port}"})
            assert code == 403 and body == b"", path
        run(hub, steps)


TOKEN = "k" * 24


@pytest.fixture
def phone(hub, tab, monkeypatch):
    """--phone: the request comes from another device on the Wi-Fi."""
    hub.token = TOKEN
    monkeypatch.setattr(web_server, "peer_is_loopback", lambda _w: False)
    return hub


class TestPhoneKey:
    def test_other_devices_need_the_key(self, phone, tab):
        phone.quit = lambda: pytest.fail("quit ran")
        async def steps(port):
            for method, path in (("GET", "/"), ("GET", "/events"), ("GET", "/log"), ("POST", "/engine/push?id=tab1"),
                                 ("POST", "/quit"), ("POST", "/control/power?w=1000"),
                                 ("POST", f"/start?k={'x' * 24}")):
                assert (await request(port, method, path))[0] == 401, path
        run(phone, steps)
        assert tab.asked == []

    def test_link_sets_the_cookie_and_drops_the_key_from_the_address(self, phone, tab):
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
        assert tab.asked == [("/start", "")]

    def test_phone_can_use_the_macs_local_name(self, phone, tab):
        async def steps(port):
            h = f"mac-mini.local:{port}"
            hdr = {"Host": h, "Origin": f"http://{h}"}
            assert (await request(port, "POST", "/start", hdr))[0] == 401
            assert (await request(port, "POST", "/start", {**hdr, "Cookie": f"x2max_k={TOKEN}"}))[0] == 200
        run(phone, steps)
        assert tab.asked == [("/start", "")]

    def test_this_computer_needs_no_key(self, hub, tab):
        hub.token = TOKEN                                   # real peer check: the test connects from 127.0.0.1
        async def steps(port):
            assert (await request(port, "POST", "/start"))[0] == 200
        run(hub, steps)

    def test_key_is_kept_between_starts_and_private(self, tmp_path):
        path = tmp_path / "config" / "phone_token"
        tok = web_access.phone_token(str(path))
        assert len(tok) >= 16 and web_access.phone_token(str(path)) == tok
        assert path.stat().st_mode & 0o077 == 0


class TestLimits:
    def test_too_many_headers(self, hub):
        async def steps(port):
            hdrs = {f"X-Junk-{i}": "1" for i in range(web_server.MAX_HEADERS + 5)}
            assert (await request(port, "GET", "/log", hdrs))[0] == 431
        run(hub, steps)

    def test_too_many_event_streams(self, hub, monkeypatch):
        monkeypatch.setattr(web_server, "MAX_CLIENTS", 2)
        async def steps(port):
            open_ = [await open_events(port) for _ in range(2)]
            await asyncio.sleep(0.05)
            code, _, _ = await request(port, "GET", "/events")
            for _, w in open_:
                w.close()
            return code
        assert run(hub, steps) == 503

    @pytest.mark.parametrize("sent", ["", "GET / HTTP/1.1\r\nHost: localhost\r\n",
                                      "POST /workout HTTP/1.1\r\nHost: localhost\r\nContent-Length: 9\r\n\r\n",
                                      "POST /engine/push?id=tab1 HTTP/1.1\r\nHost: localhost\r\nContent-Length: 9\r\n\r\n"])
    def test_a_request_that_never_finishes_is_closed(self, hub, tab, monkeypatch, sent):
        monkeypatch.setattr(web_server, "REQUEST_TIMEOUT", 0.1)

        async def steps(port):
            r, w = await asyncio.open_connection("127.0.0.1", port)
            w.write(sent.encode())
            assert await asyncio.wait_for(r.read(), 2) == b""
            w.close()
        run(hub, steps)

    def test_an_open_event_stream_outlives_the_request_timeout(self, hub, monkeypatch):
        monkeypatch.setattr(web_server, "REQUEST_TIMEOUT", 0.1)

        async def steps(port):
            r, w = await open_events(port)
            assert [(await next_event(r))[0] for _ in range(2)] == ["engine", "init"]
            await asyncio.sleep(0.3)
            hub.broadcast("live", {"power_w": 222})
            assert (await next_event(r))[0] == "live"
            w.close()
        run(hub, steps)

    def test_other_devices_cannot_use_up_the_connections(self, phone, monkeypatch):
        monkeypatch.setattr(web_server, "MAX_PER_DEVICE", 5)

        async def steps(port):
            idle = [await asyncio.open_connection("127.0.0.1", port) for _ in range(5)]
            await asyncio.sleep(0.05)
            r, w = await asyncio.open_connection("127.0.0.1", port)
            assert await asyncio.wait_for(r.read(), 1) == b""                  # that device is turned away
            w.close()
            monkeypatch.setattr(web_server, "peer_is_loopback", lambda _w: True)
            assert (await request(port, "GET", "/"))[0] == 200                 # this computer never is
            for _, w in idle:
                w.close()
            await asyncio.sleep(0.05)
            assert not phone.remote                                            # and they are given back
        run(phone, steps)

    def test_overlapping_ask_claude_requests_pay_for_one_call(self, hub):
        paid = []

        class SlowCoach:
            def evaluate(self, payload):
                paid.append(1)
                time.sleep(0.2)
                return {"review": {}}
        hub.coach = SlowCoach()

        async def steps(port):
            conns = [await asyncio.open_connection("127.0.0.1", port) for _ in range(8)]
            for _, w in conns:                               # all waiting for their body at the same time
                w.write(f"POST /coach HTTP/1.1\r\nHost: localhost:{port}\r\nContent-Length: 2\r\n\r\n".encode())
            await asyncio.sleep(0.05)
            for _, w in conns:
                w.write(b"{}")
            answers = [(await r.read()).split()[1] for r, _ in conns]
            assert sorted(answers) == [b"200"] + [b"429"] * 7
        run(hub, steps)
        assert len(paid) == len(hub.coach_calls) == 1

    def test_ask_claude_is_rate_limited(self, hub, monkeypatch):
        class SlowCoach:
            def evaluate(self, payload):
                import time as t
                t.sleep(0.3)
                return {"review": {}}
        hub.coach = SlowCoach()
        body = json.dumps({"ride": {}}).encode()
        async def steps(port):
            first = asyncio.create_task(request(port, "POST", "/coach", body=body))
            await asyncio.sleep(0.1)
            busy = await request(port, "POST", "/coach", body=body)
            assert (await first)[0] == 200
            assert busy[0] == 429 and b"already" in busy[2]
            hub.coach_calls = [time.monotonic()] * web_server.COACH_PER_HOUR
            code, _, b = await request(port, "POST", "/coach", body=body)
            assert code == 429 and b"last hour" in b
        run(hub, steps)
