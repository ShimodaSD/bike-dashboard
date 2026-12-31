"""Tiny dependency-free web server: the dashboard page, the live feed (Server-Sent Events), button
presses for the engine tab (hub.py), the training log, Garmin and Ask Claude."""
import asyncio
import gzip
import hmac
import json
import os
import socket
import time
import urllib.parse
import zlib

import training_log
from coach import CoachError
from garmin_rides import GarminError, same_ride
from hub import Client, Gap, Hub
from paths import HTML_PATH
from settings_store import MAX_WORKOUT, clean_workout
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

MAX_COACH_BODY = 200_000                    # bytes: a ride summary is ~5 KB, a plan's training log ~10 KB
MAX_HEADERS = 64                            # header lines in one request (a browser sends ~15)
MAX_CLIENTS = 20                            # open /events streams (dashboard tabs, phones, pop-outs)
MAX_PUSH = 64_000_000                       # bytes: a 10-hour ride sent again in one piece is ~8 MB
COACH_PER_HOUR = 20                         # Ask Claude calls: each one is paid for with your API key
REQUEST_TIMEOUT = 10                        # s to send a whole request: an idle connection is closed
MAX_PER_DEVICE = 30                         # open connections from one other device (--phone)
MAX_REMOTE = 100                            # ... and from all of them: macOS allows a program 256 open files
# On every answer: no other site may show the dashboard in a frame (and trick you into clicking it),
# load its files or have a browser guess their type. The page's own policy is in dashboard/build.mjs;
# frame-ancestors only works as a header.
SECURITY_HEADERS = ("X-Frame-Options: DENY\r\nContent-Security-Policy: frame-ancestors 'none'\r\n"
                    "X-Content-Type-Options: nosniff\r\nCross-Origin-Resource-Policy: same-origin\r\n")


# Button presses from any screen, done by the engine tab (Engine.handle() in dashboard/src/engine/engine.ts).
COMMANDS = {"/lap", "/start", "/finish", "/resume", "/pause", "/clear", "/ride/weight", "/workout", "/devices/off",
            "/control", "/control/grade", "/control/power", "/control/sim",
            "/ftp-test/start", "/ftp-test/cancel", "/ftp-test/delete",
            "/climb/run", "/climb/clear"}


async def read_body(reader, headers, limit):
    """ValueError when it is too long; TimeoutError (the connection is closed) when it doesn't arrive."""
    n = int(headers.get("content-length", "0"))
    if not 0 <= n <= limit:
        raise ValueError("bad length")
    async with asyncio.timeout(REQUEST_TIMEOUT):
        return await reader.readexactly(n) if n else b""


async def refuse(writer, code, text="", extra=""):
    body = text.encode()
    writer.write(f"HTTP/1.1 {code}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {len(body)}\r\n"
                 f"Cache-Control: no-store\r\n{SECURITY_HEADERS}{extra}Connection: close\r\n\r\n".encode() + body)
    await writer.drain()


async def handle_http(reader, writer, hub: Hub):
    client = gone = None
    loopback = peer_is_loopback(writer)
    device = None if loopback else (writer.get_extra_info("peername") or ("?",))[0]
    if device:
        hub.remote[device] += 1
    try:
        # Before anything is read: a device on the Wi-Fi can't use up the open files with connections
        # it leaves hanging. This computer's own browser is never turned away.
        if device and (hub.remote[device] > MAX_PER_DEVICE or hub.remote.total() > MAX_REMOTE):
            return                                  # closed below
        async with asyncio.timeout(REQUEST_TIMEOUT):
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
        if not is_local_host(headers.get("host"), loopback) or (method == "POST" and origin
                                                                 and urllib.parse.urlsplit(origin).netloc != headers.get("host")):
            return await refuse(writer, "403 Forbidden")
        # Browsers say when another site's page makes the request (an <img> of /log/garmin?refresh=1
        # would call Garmin, one of /events?engine=1 would take the ride from your tab): only a link
        # to the dashboard itself may come from there.
        if path not in ("/", "/index.html") and headers.get("sec-fetch-site", "none") not in ("same-origin", "none"):
            return await refuse(writer, "403 Forbidden")
        # --phone: another device on the Wi-Fi needs the key (?k= from the printed link, then the cookie)
        set_cookie = ""
        if hub.token and not loopback:
            k = params.pop("k", None)
            if k is not None and hmac.compare_digest(k.encode(), hub.token.encode()):
                set_cookie = (f"Set-Cookie: {TOKEN_COOKIE}={hub.token}; Path=/; Max-Age={TOKEN_MAX_AGE}; "
                              f"HttpOnly; SameSite=Strict\r\n")
                if method == "GET" and path in ("/", "/index.html"):     # the key out of the address bar
                    return await refuse(writer, "303 See Other", extra=f"Location: /\r\n{set_cookie}")
            elif not hmac.compare_digest((cookie(headers, TOKEN_COOKIE) or "").encode(), hub.token.encode()):
                return await refuse(writer, "401 Unauthorized",
                                    "Open the dashboard with the link the logger printed on the Mac "
                                    "(it ends in ?k=...), or scan it from there.\n")

        gz_ok = "gzip" in headers.get("accept-encoding", "")

        if path == "/events":
            if len(hub.clients) >= MAX_CLIENTS:
                return await refuse(writer, "503 Service Unavailable", "Too many open dashboards.\n")
            # gzip as one stream, flushed after each event: the ride so far (init) shrinks ~12x
            gz = zlib.compressobj(6, zlib.DEFLATED, 31) if gz_ok else None

            def enc(b):
                return gz.compress(b) + gz.flush(zlib.Z_SYNC_FLUSH) if gz else b
            writer.write(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n"
                         + (b"Content-Encoding: gzip\r\n" if gz else b"")
                         + b"Cache-Control: no-cache\r\n" + (SECURITY_HEADERS + set_cookie).encode() + b"Connection: keep-alive\r\n\r\n")
            sock = writer.get_extra_info("socket")
            if sock is not None:                    # send each event at once (no Nagle delay)
                try:
                    sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                except OSError:
                    pass
            # ?live=2 : at most 2 instant updates per second (phone: saves battery)
            # ?id=..&engine=1&bt=1 : a tab that can run the ride (bt: its browser has Bluetooth; a demo
            # doesn't need it). Only on this computer: that tab gets to write the ride files.
            try:
                gap = 1 / max(0.5, float(params["live"])) if params.get("live") else 0.0
            except ValueError:
                gap = 0.0
            can_run = (params.get("engine") == "1" and (params.get("bt") == "1" or hub.demo)
                       and loopback)
            client = Client(params.get("id"), can_run, gap)
            hub.join(client)
            gone = asyncio.ensure_future(reader.read())      # ends when the tab closes, so another can take over at once
            while True:
                get = asyncio.ensure_future(client.queue.get())
                await asyncio.wait({get, gone}, timeout=15, return_when=asyncio.FIRST_COMPLETED)
                if gone.done():
                    get.cancel()
                    return
                if get.done():
                    msg = get.result()
                else:
                    get.cancel()
                    msg = b": keep-alive\n\n"
                writer.write(enc(msg))
                await writer.drain()

        extra, gz_body = "", None
        if method == "POST" and path in COMMANDS:
            try:
                data = await read_body(reader, headers, MAX_WORKOUT)
                if path == "/workout" and data:
                    data = json.dumps(clean_workout(json.loads(data))).encode()
                ok = await hub.command(f"{path}?{query}" if query else path, data.decode())
                body, code = ((b"ok", "200 OK") if ok else (b"not now", "409 Conflict") if ok is False
                              else (b"no dashboard is running the ride", "503 Service Unavailable"))
            except (ValueError, asyncio.IncompleteReadError):
                body, code = b"bad request", "400 Bad Request"
            ctype = "text/plain"
        elif path in ("/engine/push", "/engine/fit") and method == "POST":
            # The engine tab: what happened since its last push, and the finished ride's .FIT
            ctype = "text/plain"
            if not loopback or not hub.is_owner(params.get("id")):
                body, code = b"not the engine tab", "403 Forbidden"
            else:
                try:
                    data = await read_body(reader, headers, MAX_PUSH)
                    if path == "/engine/push":
                        hub.push(json.loads(data))
                    else:
                        hub.files.save_fit(params.get("name"), data)
                    body, code = b"ok", "200 OK"
                except Gap:
                    body, code = b"send the whole ride", "409 Conflict"
                except TimeoutError:                      # an OSError too, but not the disk's
                    raise
                except (ValueError, KeyError, TypeError, AttributeError, asyncio.IncompleteReadError):
                    body, code = b"bad request", "400 Bad Request"
                except OSError as e:                      # disk full, folder gone: the tab keeps it and tries again
                    print(f"Could not write the ride: {e}")
                    body, code = b"could not write the ride", "507 Insufficient Storage"
        elif path == "/engine/claim" and method == "POST":
            ok = loopback and hub.claim(params.get("id"))
            body, ctype, code = (b"ok", "text/plain", "200 OK") if ok else (b"not now", "text/plain", "409 Conflict")
        elif path == "/quit" and method == "POST" and hub.quit:
            print("Stop pressed on the dashboard")
            hub.quit()
            body, ctype, code = b"ok", "text/plain", "200 OK"
        elif path in ("/coach", "/coach/plan") and method == "POST" and hub.coach:
            # Ask Claude to evaluate a ride, or to plan training: JSON body from the dashboard, JSON answer.
            # One at a time and COACH_PER_HOUR an hour: each call is paid for with the API key.
            # The body is read first: nothing awaits between the checks and coach_busy = True, so
            # requests that arrive together can't all pass them.
            try:
                payload = json.loads(await read_body(reader, headers, MAX_COACH_BODY))
                now = time.monotonic()
                hub.coach_calls = [t for t in hub.coach_calls if now - t < 3600]
                if hub.coach_busy:
                    result, code = {"error": "Claude is already working on an answer. Wait for that one."}, "429 Too Many Requests"
                elif len(hub.coach_calls) >= COACH_PER_HOUR:
                    result, code = ({"error": f"That's {COACH_PER_HOUR} questions to Claude in the last hour. Try again later."},
                                    "429 Too Many Requests")
                else:
                    hub.coach_busy = True
                    hub.coach_calls.append(now)
                    try:
                        ask = hub.coach.plan if path == "/coach/plan" else hub.coach.evaluate
                        result, code = await asyncio.to_thread(ask, payload), "200 OK"
                    finally:
                        hub.coach_busy = False
            except CoachError as e:
                result, code = {"error": str(e)}, "503 Service Unavailable"
            except (ValueError, asyncio.IncompleteReadError):
                result, code = {"error": "Bad request."}, "400 Bad Request"
            body, ctype = json.dumps(result).encode(), "application/json"
        elif path == "/garmin/activity.fit" and hub.coach:
            try:
                body = await asyncio.to_thread(hub.coach.garmin.fit, params.get("id", ""))
                ctype, code = "application/vnd.ant.fit", "200 OK"
            except GarminError as e:
                body, ctype, code = json.dumps({"error": str(e)}).encode(), "application/json", "503 Service Unavailable"
            except ValueError:
                body, ctype, code = json.dumps({"error": "Bad activity id."}).encode(), "application/json", "400 Bad Request"
        elif path == "/log" and hub.log:
            # Past rides page: the training log (training_log.py)
            rides = await asyncio.to_thread(hub.log.rides)
            tests = hub.settings.values["ftpTests"]      # for older rides' FTP (Ask Claude reads it here)
            body, ctype, code = json.dumps({"rides": rides, "ftp_tests": tests}).encode(), "application/json", "200 OK"
        elif path == "/log/ride.csv" and hub.log:
            src = hub.log.csv_path(params.get("id"))
            if src:
                with open(src, "rb") as fh:
                    body = fh.read()
                ctype, code = "text/csv", "200 OK"
            else:
                body, ctype, code = b"no such ride", "text/plain", "404 Not Found"
        elif path == "/log/workout.json" and hub.log:
            # Stats page: the workout a ride followed, saved at Start (none: 404)
            src = hub.log.workout_file(params.get("id"))
            if src:
                with open(src, "rb") as fh:
                    body = fh.read()
                ctype, code = "application/json", "200 OK"
            else:
                body, ctype, code = b"no workout", "text/plain", "404 Not Found"
        elif path == "/log/garmin" and hub.log and hub.coach:
            # Garmin cycling activities from the last year that weren't recorded here
            try:
                rows = await asyncio.to_thread(hub.coach.garmin.rides, 100, params.get("refresh") == "1")
                local = await asyncio.to_thread(hub.log.rides)
                result, code = {"rides": training_log.garmin_only(rows, local, same_ride)}, "200 OK"
            except GarminError as e:
                result, code = {"error": str(e)}, "503 Service Unavailable"
            body, ctype = json.dumps(result).encode(), "application/json"
        elif path == "/ride.fit":
            # The finished ride's file, as saved
            try:
                if not hub.files.fit_path or hub.recording:
                    raise FileNotFoundError
                with open(hub.files.fit_path, "rb") as fh:
                    body = fh.read()
                ctype, code = "application/vnd.ant.fit", "200 OK"
                extra = f'Content-Disposition: attachment; filename="{os.path.basename(hub.files.fit_path)}"\r\n'
            except OSError:
                body, ctype, code = b"no finished ride", "text/plain", "409 Conflict"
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
                     f"Content-Length: {len(body)}\r\nCache-Control: no-store\r\n{SECURITY_HEADERS}{extra}{set_cookie}"
                     f"Connection: close\r\n\r\n".encode() + body)
        await writer.drain()
    except (ConnectionError, asyncio.IncompleteReadError, OSError, ValueError):
        pass                                    # ValueError: a line longer than the reader's limit
    finally:
        if device:
            hub.remote[device] -= 1
            if not hub.remote[device]:
                del hub.remote[device]
        if gone is not None:
            gone.cancel()
        if client is not None:
            hub.leave(client)
        try:
            writer.close()
        except Exception:
            pass
