"""Hub: passes the ride between the browser tab that runs it and everything else.

The ride itself (Bluetooth, the 1 Hz timeline, trainer control, the FTP test, the .FIT) runs in one
dashboard tab in Chrome or Edge on this computer: the engine tab (dashboard/src/engine/). The hub

  * picks that tab: the first one on this computer that can use Bluetooth. When it closes, the next
    one takes over with the ride so far,
  * keeps a copy of the ride and hands every second to RideFiles, so a closed tab loses nothing,
  * relays the ride to the other tabs and phones, and their button presses back to the engine tab.

Every tab holds GET /events open. The engine tab is told so by an `engine` event, gets `command`
events, and answers with POST /engine/push: a JSON list of [event name, data].
"""
import asyncio
import json
import time
from collections import Counter

NO_ENGINE = {"state": "off", "connected": False, "device": None, "hr": {"state": "off", "device": None}}
RELAYED = ("live", "preview")            # shown on the other screens, never saved


class Gap(Exception):
    """The engine tab sent a second that doesn't follow the last one: it has to send the whole ride."""


class Client:
    """One open /events stream. can_run: a tab on this computer that can use Bluetooth."""

    def __init__(self, cid=None, can_run=False, gap=0.0):
        self.id, self.can_run, self.gap, self.last = cid, can_run and bool(cid), gap, 0.0
        self.queue = asyncio.Queue(maxsize=600)

    def send(self, event, data):
        now = time.monotonic()
        if event == "live" and self.gap:
            if now - self.last < self.gap - 0.05:
                return                                  # this tab asked for fewer updates
            self.last = now
        try:
            self.queue.put_nowait(f"event: {event}\ndata: {json.dumps(data)}\n\n".encode())
        except asyncio.QueueFull:
            pass


class Hub:
    def __init__(self, files, settings, demo=False, coach=None, log=None):
        self.files, self.settings, self.demo = files, settings, demo
        self.coach = coach                 # Coach: Ask Claude (coach.py)
        self.log = log                     # TrainingLog: the rides in rides/ (training_log.py)
        self.token = None                  # --phone: the key other devices need (None: this computer only)
        self.quit = None                   # stops the logger (Stop button)
        self.coach_busy = False            # an Ask Claude call is running
        self.coach_calls = []              # monotonic times of the Ask Claude calls in the last hour
        self.remote = Counter()            # open connections per other device (address -> how many)
        self.clients = []                  # open tabs, oldest first
        self.owner = None                  # the engine tab's Client
        self.history, self.laps = [], [0]
        self.status = {**NO_ENGINE, "ride": {"state": "ready", "n": 0, "fit": None, "paused": False, "kg": None,
                                             "ftp": None, "dir": files.run_dir}}
        if coach is not None:
            self.status["coach"] = coach.status()
        self.replies = {}                  # command number -> Future with the engine tab's answer
        self.command_n = 0

    # -- the ride, as training_log.py asks for it
    @property
    def recording(self):
        return self.status.get("ride", {}).get("state") == "recording"

    @property
    def sess_path(self):
        return self.files.csv_path

    # -- tabs ----------------------------------------------------------------
    def join(self, client):
        self.clients.append(client)
        if self.owner is None and client.can_run:
            self._give(client)
        else:
            client.send("engine", self._engine(client))
            client.send("init", {"history": self.history, "laps": self.laps, "status": self.status})
            if self.owner:
                self.owner.send("engine", self._engine(self.owner))      # one more screen to feed

    def leave(self, client):
        if client not in self.clients:
            return
        self.clients.remove(client)
        if client is not self.owner:
            if self.owner:
                self.owner.send("engine", self._engine(self.owner))
            return
        self.owner = None
        for f in self.replies.values():
            if not f.done():
                f.set_result(False)
        self.status = {**self.status, **NO_ENGINE}
        self.status.pop("control", None)                                  # the trainer went with the tab
        heir = next((c for c in self.clients if c.can_run), None)
        if heir:
            self._give(heir)
        else:
            self.broadcast("status", self.status)
            self._tell_all()

    def _engine(self, client):
        return {"owner": client is self.owner, "running": self.owner is not None,
                "viewers": len(self.clients) - (self.owner is not None)}

    def _tell_all(self):
        for c in self.clients:
            if c is not self.owner:
                c.send("engine", self._engine(c))

    def _give(self, client):
        """Make this tab the engine tab: it gets the saved settings and the ride so far."""
        self.owner = client
        seed = {"demo": self.demo, "dir": self.files.run_dir, "settings": self.settings.values,
                "ride": self.status["ride"], "history": self.history, "laps": self.laps,
                "test": (self.status.get("ftp") or {}).get("test"), "coach": self.status.get("coach")}
        client.send("engine", {**self._engine(client), "seed": seed})
        self._tell_all()

    def claim(self, cid):
        """A tab that already runs a ride is back after the logger restarted, but another tab was
        faster: it takes over again, unless that other one has a trainer or a ride by now."""
        client = next((c for c in self.clients if c.id == cid and c.can_run), None)
        if client is None or (client is not self.owner and (self.recording or self.status.get("connected"))):
            return False
        if client is not self.owner:
            old = self.owner
            self._give(client)
            if old:
                old.send("engine", self._engine(old))
        return True

    def broadcast(self, event, data):
        for c in self.clients:
            if c is not self.owner:
                c.send(event, data)

    # -- from the engine tab ----------------------------------------------------
    def is_owner(self, cid):
        return self.owner is not None and self.owner.id == cid

    def push(self, events):
        """What happened in the engine tab since its last push. ValueError if it isn't that."""
        if not isinstance(events, list):
            raise ValueError("not a list")
        for item in events:
            if not (isinstance(item, list) and len(item) == 2 and isinstance(item[0], str)):
                raise ValueError("not an event")
            name, data = item
            if name in RELAYED:
                self.broadcast(name, data)
            elif name == "sample":
                self._sample(data)
            elif name == "status":
                self._status(data)
                self.broadcast("status", self.status)
            elif name == "laps":
                self.laps = [int(i) for i in data]
                self.broadcast("laps", self.laps)
            elif name == "init":
                self.history, self.laps = list(data["history"]), [int(i) for i in data["laps"]]
                self._status(data["status"], whole=True)
                self.broadcast("init", {"history": self.history, "laps": self.laps, "status": self.status})
            elif name == "raw":
                self.files.add_raw(data)
            elif name == "save":
                self.settings.save(data["key"], data["value"])
            elif name == "reply":
                f = self.replies.get(data["id"])
                if f and not f.done():
                    f.set_result(bool(data["ok"]))
            else:
                raise ValueError("unknown event")

    def _sample(self, s):
        t = s["t"]
        if t < len(self.history):
            return                                    # sent twice: a push that was retried
        if t > len(self.history):
            raise Gap
        self.history.append(s)
        self.files.sync(self.status, self.history)
        self.broadcast("sample", s)

    def _status(self, status, whole=False):
        """whole: self.history is already this ride's (an init), not the last one's."""
        ride, old = status["ride"], self.status["ride"]
        if not whole and ride["state"] == "recording" and (ride["dir"], ride["n"]) != (old["dir"], old["n"]):
            self.history, self.laps = [], [0]         # a new ride: its init follows
        self.status = status
        self.files.sync(status, self.history)
        if ride["state"] != old["state"]:
            n = len(self.history)
            print(f"Ride {ride.get('n')} {ride['state']}" + (f": {n // 60}:{n % 60:02d}" if n else ""))

    # -- to the engine tab --------------------------------------------------------
    async def command(self, path, body=None, timeout=5.0):
        """A button pressed on another screen. True: done, False: refused, None: no engine tab answered."""
        owner = self.owner
        if owner is None:
            return None
        self.command_n += 1
        n, fut = self.command_n, asyncio.get_running_loop().create_future()
        self.replies[n] = fut
        owner.send("command", {"id": n, "path": path, "body": body})
        try:
            return await asyncio.wait_for(fut, timeout)
        except asyncio.TimeoutError:
            return None
        finally:
            self.replies.pop(n, None)

    async def close(self):
        """The logger is stopping: the engine tab finishes the ride, lets go of the trainer and
        sends the last seconds and the .FIT."""
        if self.owner:
            await self.command("/shutdown", timeout=6.0)
        self.files.close()
