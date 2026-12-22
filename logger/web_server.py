"""Tiny dependency-free web server: the dashboard page, its Server-Sent Events and its commands.
dashboard/src/web/engine.ts ports handle_http() to the website build: change both together."""
import asyncio
import gzip
import hmac
import json
import math
import os
import socket
import time
import urllib.parse
import zlib
from datetime import datetime

import training_log
import workout_store
from coach import CoachError
from device_choice import ROLES
from fit_file import build_fit
from garmin_rides import GarminError, same_ride
from live_state import Live
from paths import HTML_PATH
from web_access import TOKEN_COOKIE, TOKEN_MAX_AGE, cookie, is_local_host, peer_is_loopback

_page = {"key": None}                       # dashboard.html and its gzip, reread when the file changes
GZIP_TYPES = ("text/", "application/json")  # compressed for browsers that accept it (a phone on Wi-Fi)


def dashboard_page():
    """(html, gzipped html), cached until dashboard.html changes (pnpm build)."""
    st = os.stat(HTML_PATH)
    if _page["key"] != (st.st_mtime_ns, st.st_size):
        with open(HTML_PATH, "rb") as f:
            raw = f.read()
        _page.update(key=(st.st_mtime_ns, st.st_size), raw=raw, gz=gzip.compress(raw, 6, mtime=0))
    return _page["raw"], _page["gz"]

MAX_COACH_BODY = 200_000                    # bytes: a ride summary is ~5 KB
MAX_HEADERS = 64                            # header lines in one request (a browser sends ~15)
MAX_CLIENTS = 20                            # open /events streams (dashboard tabs, phones, pop-outs)
COACH_PER_HOUR = 20                         # Ask Claude calls: each one is paid for with your API key


def rider_kg(params):
    """?kg= from the dashboard: the rider's weight to 0.1 kg, or None if missing or implausible."""
    try:
        kg = round(finite(params.get("kg", "")), 1)
    except (ValueError, OverflowError):
        return None
    return kg if 30 <= kg <= 200 else None


def rider_ftp(params):
    """?ftp= from the dashboard: the rider's FTP in W, or None if missing or implausible."""
    try:
        ftp = round(finite(params.get("ftp", "")))
    except (ValueError, OverflowError):
        return None
    return ftp if 50 <= ftp <= 600 else None


def finite(text):
    """float() that refuses nan and inf (they would clamp to the hardest grade / most power)."""
    v = float(text)
    if not math.isfinite(v):
        raise ValueError("not a finite number")
    return v


async def refuse(writer, code, text="", extra=""):
    body = text.encode()
    writer.write(f"HTTP/1.1 {code}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {len(body)}\r\n"
                 f"Cache-Control: no-store\r\n{extra}Connection: close\r\n\r\n".encode() + body)
    await writer.drain()


async def handle_http(reader, writer, live: Live):
    q = None
    try:
        line = (await reader.readline()).decode("latin-1").split()
        method, path = (line[0], line[1]) if len(line) >= 2 else ("GET", "/")
        headers = {}
        while (h := await reader.readline()) not in (b"\r\n", b"\n", b""):
            if len(headers) >= MAX_HEADERS:
                return await refuse(writer, "431 Request Header Fields Too Large")
            k, _, v = h.decode("latin-1").partition(":")
            headers[k.strip().lower()] = v.strip()
        path, _, query = path.partition("?")
        params = dict(urllib.parse.parse_qsl(query))
        # A page on another site that makes its own name resolve to this computer (DNS rebinding)
        # could otherwise read the ride, the training log and Garmin data: every request must name
        # this computer. Any web page can also POST to localhost; browsers send Origin, so refuse
        # other sites' POSTs.
        origin = headers.get("origin")
        if not is_local_host(headers.get("host")) or (method == "POST" and origin
                                                       and urllib.parse.urlsplit(origin).netloc != headers.get("host")):
            return await refuse(writer, "403 Forbidden")
        # --phone: another device on the Wi-Fi needs the key (?k= from the printed link, then the cookie)
        set_cookie = ""
        if live.token and not peer_is_loopback(writer):
            k = params.pop("k", None)
            if k is not None and hmac.compare_digest(k.encode(), live.token.encode()):
                set_cookie = (f"Set-Cookie: {TOKEN_COOKIE}={live.token}; Path=/; Max-Age={TOKEN_MAX_AGE}; "
                              f"HttpOnly; SameSite=Strict\r\n")
                if method == "GET" and path in ("/", "/index.html"):     # the key out of the address bar
                    return await refuse(writer, "303 See Other", extra=f"Location: /\r\n{set_cookie}")
            elif not hmac.compare_digest((cookie(headers, TOKEN_COOKIE) or "").encode(), live.token.encode()):
                return await refuse(writer, "401 Unauthorized",
                                    "Open the dashboard with the link the logger printed on the Mac "
                                    "(it ends in ?k=...), or scan it from there.\n")

        gz_ok = "gzip" in headers.get("accept-encoding", "")

        if path == "/events":
            if len(live.clients) >= MAX_CLIENTS:
                return await refuse(writer, "503 Service Unavailable", "Too many open dashboards.\n")
            # gzip as one stream, flushed after each event: the ride so far (init) shrinks ~12x
            gz = zlib.compressobj(6, zlib.DEFLATED, 31) if gz_ok else None

            def enc(b):
                return gz.compress(b) + gz.flush(zlib.Z_SYNC_FLUSH) if gz else b
            writer.write(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n"
                         + (b"Content-Encoding: gzip\r\n" if gz else b"")
                         + b"Cache-Control: no-cache\r\n" + set_cookie.encode() + b"Connection: keep-alive\r\n\r\n")
            init = {"history": live.history, "laps": live.laps, "status": live.status}
            sock = writer.get_extra_info("socket")
            if sock is not None:                    # send each event at once (no Nagle delay)
                try:
                    sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                except OSError:
                    pass
            writer.write(enc(f"event: init\ndata: {json.dumps(init)}\n\n".encode()))
            await writer.drain()
            q = asyncio.Queue(maxsize=600)
            # /events?live=2 : at most 2 instant updates per second (phone: saves battery)
            try:
                q.live_gap = 1 / max(0.5, float(params.get("live", 0))) if params.get("live") else 0
            except ValueError:
                q.live_gap = 0
            q.live_last = 0.0
            live.clients.add(q)
            while True:
                try:
                    msg = await asyncio.wait_for(q.get(), timeout=15)
                except asyncio.TimeoutError:
                    msg = b": keep-alive\n\n"
                writer.write(enc(msg))
                await writer.drain()

        extra, gz_body = "", None
        if path == "/lap" and method == "POST":
            live.add_lap()
            body, ctype, code = b"ok", "text/plain", "200 OK"
        elif path.startswith("/devices/") and method == "POST" and live.devices:
            devs, act, role = live.devices, path[len("/devices/"):], params.get("role")
            body, ctype, code = b"ok", "text/plain", "200 OK"
            if act == "scan":
                devs.scan()
            elif role in ROLES and act == "use" and 0 < len(params.get("address", "")) <= 200:
                asyncio.ensure_future(devs.set(role, {"mode": "device", "address": params["address"],
                                                      "name": params.get("name", "")[:100] or None}))
            elif role in ROLES and act == "auto":
                asyncio.ensure_future(devs.set(role, {"mode": "auto"}))
            elif role in ROLES and act == "search":         # search back on: the saved device, else any
                c = devs.choice[role]
                asyncio.ensure_future(devs.set(role, {**c, "mode": "device"} if c.get("address")
                                               else {"mode": "auto"}))
            elif role in ROLES and act == "off":
                asyncio.ensure_future(devs.set(role, {**devs.choice[role], "mode": "off"}))
            else:
                body, code = b"bad request", "400 Bad Request"
        elif path.startswith("/control") and method == "POST" and live.control:
            ctl, act = live.control, path[len("/control"):]
            body, ctype, code = b"ok", "text/plain", "200 OK"
            try:
                if act == "" and params.get("on") in ("0", "1"):
                    ctl.set_enabled(params["on"] == "1")
                elif act == "/grade":
                    ctl.set_grade(finite(params["pct"]))
                elif act == "/power":
                    ctl.set_power(finite(params["w"]))
                elif act == "/sim" and params and set(params) <= {"difficulty", "crr", "cw"}:
                    ctl.set_sim(**{k: finite(v) for k, v in params.items()})
                else:
                    raise ValueError
            except (KeyError, ValueError, OverflowError):
                body, code = b"bad request", "400 Bad Request"
        elif path == "/quit" and method == "POST" and live.quit:
            print("Stop pressed on the dashboard")
            live.quit()
            body, ctype, code = b"ok", "text/plain", "200 OK"
        elif path == "/clear" and method == "POST":
            live.clear()
            body, ctype, code = b"ok", "text/plain", "200 OK"
        elif path in ("/start", "/finish") and method == "POST":
            live.start_ride(rider_kg(params), rider_ftp(params)) if path == "/start" else live.finish_ride()
            body, ctype, code = b"ok", "text/plain", "200 OK"
        elif path == "/ride/weight" and method == "POST":
            ok = live.set_ride_kg(rider_kg(params))
            body, ctype = (b"ok", "text/plain") if ok else (b"not recording", "text/plain")
            code = "200 OK" if ok else "409 Conflict"
        elif path.startswith("/ftp-test/") and method == "POST" and live.ftp_tests:
            ft, act = live.ftp_tests, path[len("/ftp-test/"):]
            try:
                ftp = int(finite(params["ftp"])) if params.get("ftp") else None
                ok = (ft.start(ftp if ftp and 50 <= ftp <= 600 else None, rider_kg(params)) if act == "start"
                      else ft.cancel() if act == "cancel"
                      else ft.delete(params["id"]) if act == "delete"
                      else None)
            except (KeyError, ValueError, OverflowError):
                ok = None
            body, ctype = (b"ok" if ok else b"bad request" if ok is None else b"not now"), "text/plain"
            code = "200 OK" if ok else "400 Bad Request" if ok is None else "409 Conflict"
        elif path == "/coach" and method == "POST" and live.coach:
            # Ask Claude to evaluate a ride: JSON body from the dashboard, JSON answer.
            # One at a time and COACH_PER_HOUR an hour: each call is paid for with the API key.
            now = time.monotonic()
            live.coach_calls = [t for t in live.coach_calls if now - t < 3600]
            try:
                if live.coach_busy:
                    result, code = {"error": "Claude is already reviewing a ride. Wait for that answer."}, "429 Too Many Requests"
                elif len(live.coach_calls) >= COACH_PER_HOUR:
                    result, code = ({"error": f"That's {COACH_PER_HOUR} reviews in the last hour. Try again later."},
                                    "429 Too Many Requests")
                else:
                    n = int(headers.get("content-length", "0"))
                    if not 0 < n <= MAX_COACH_BODY:
                        raise ValueError("bad length")
                    payload = json.loads(await reader.readexactly(n))
                    live.coach_busy = True
                    live.coach_calls.append(now)
                    try:
                        result, code = await asyncio.to_thread(live.coach.evaluate, payload), "200 OK"
                    finally:
                        live.coach_busy = False
            except CoachError as e:
                result, code = {"error": str(e)}, "503 Service Unavailable"
            except (ValueError, asyncio.IncompleteReadError):
                result, code = {"error": "Bad request."}, "400 Bad Request"
            body, ctype = json.dumps(result).encode(), "application/json"
        elif path == "/garmin/activity.fit" and live.coach:
            try:
                body = await asyncio.to_thread(live.coach.garmin.fit, params.get("id", ""))
                ctype, code = "application/vnd.ant.fit", "200 OK"
            except GarminError as e:
                body, ctype, code = json.dumps({"error": str(e)}).encode(), "application/json", "503 Service Unavailable"
            except ValueError:
                body, ctype, code = json.dumps({"error": "Bad activity id."}).encode(), "application/json", "400 Bad Request"
        elif path == "/log" and live.log:
            # Past rides page: the training log (training_log.py)
            rides = await asyncio.to_thread(live.log.rides)
            tests = live.ftp_tests.results if live.ftp_tests else []      # for older rides' FTP (Ask Claude reads it here)
            body, ctype, code = json.dumps({"rides": rides, "ftp_tests": tests}).encode(), "application/json", "200 OK"
        elif path == "/log/ride.csv" and live.log:
            src = live.log.csv_path(params.get("id"))
            if src:
                with open(src, "rb") as fh:
                    body = fh.read()
                ctype, code = "text/csv", "200 OK"
            else:
                body, ctype, code = b"no such ride", "text/plain", "404 Not Found"
        elif path == "/log/workout.json" and live.log:
            # Stats page: the workout a ride followed, saved at Start (none: 404)
            src = live.log.workout_file(params.get("id"))
            if src:
                with open(src, "rb") as fh:
                    body = fh.read()
                ctype, code = "application/json", "200 OK"
            else:
                body, ctype, code = b"no workout", "text/plain", "404 Not Found"
        elif path == "/log/garmin" and live.log and live.coach:
            # Garmin cycling activities from the last year that weren't recorded here
            try:
                rows = await asyncio.to_thread(live.coach.garmin.rides, 100, params.get("refresh") == "1")
                local = await asyncio.to_thread(live.log.rides)
                result, code = {"rides": training_log.garmin_only(rows, local, same_ride)}, "200 OK"
            except GarminError as e:
                result, code = {"error": str(e)}, "503 Service Unavailable"
            body, ctype = json.dumps(result).encode(), "application/json"
        elif path == "/workout" and method == "POST" and live.workout:
            # Load (JSON body from the dashboard) or remove (empty body) the workout
            try:
                n = int(headers.get("content-length", "0"))
                if not 0 <= n <= workout_store.MAX_BODY:
                    raise ValueError("bad length")
                live.workout.set(json.loads(await reader.readexactly(n)) if n else None)
                body, code = b"ok", "200 OK"
            except (ValueError, asyncio.IncompleteReadError):
                body, code = b"bad request", "400 Bad Request"
            ctype = "text/plain"
        elif path == "/pause" and method == "POST":
            # Pause / continue the ride in progress: /pause?on=1 or /pause?on=0
            ok = live.set_paused(params.get("on") == "1")
            body, ctype = (b"ok", "text/plain") if ok else (b"not now", "text/plain")
            code = "200 OK" if ok else "409 Conflict"
        elif path == "/resume" and method == "POST":
            ok = live.resume_ride()
            body, ctype = (b"ok", "text/plain") if ok else (b"nothing to resume", "text/plain")
            code = "200 OK" if ok else "409 Conflict"
        elif path == "/ride.fit":
            try:
                if live.fit_path and not live.recording:     # the saved file
                    with open(live.fit_path, "rb") as fh:
                        body = fh.read()
                    name = os.path.basename(live.fit_path)
                else:                                         # ride so far (off the event loop: ~20 ms an hour)
                    body = await asyncio.to_thread(build_fit, list(live.history), list(live.laps),
                                                   live.status["ride"].get("kg"))
                    name = (live.ride_start or datetime.now()).strftime("ride_%Y%m%d_%H%M%S.fit")
                ctype, code = "application/vnd.ant.fit", "200 OK"
                extra = f'Content-Disposition: attachment; filename="{name}"\r\n'
            except (ValueError, OSError):
                body, ctype, code = b"no ride recorded yet", "text/plain", "409 Conflict"
        elif path in ("/", "/index.html"):
            try:
                body, gz_body = dashboard_page()
                ctype, code = "text/html; charset=utf-8", "200 OK"
            except FileNotFoundError:
                body = b"dashboard/dashboard.html not found: run  cd dashboard && pnpm build"
                ctype, code = "text/plain", "500 Internal Server Error"
        else:
            body, ctype, code = b"not found", "text/plain", "404 Not Found"
        if gz_ok and len(body) > 1024 and ctype.startswith(GZIP_TYPES):
            body = gz_body if gz_body is not None else gzip.compress(body, 6, mtime=0)
            extra += "Content-Encoding: gzip\r\nVary: Accept-Encoding\r\n"
        writer.write(f"HTTP/1.1 {code}\r\nContent-Type: {ctype}\r\n"
                     f"Content-Length: {len(body)}\r\nCache-Control: no-store\r\n{extra}{set_cookie}"
                     f"Connection: close\r\n\r\n".encode() + body)
        await writer.drain()
    except (ConnectionError, asyncio.IncompleteReadError, OSError, ValueError):
        pass                                    # ValueError: a line longer than the reader's limit
    finally:
        if q is not None:
            live.clients.discard(q)
        try:
            writer.close()
        except Exception:
            pass
