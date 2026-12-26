"""Ask Claude, like a coach. Two questions, both on request only (nothing is sent until you press
the button on the dashboard):

- evaluate(): the dashboard's Ride review plus your recent Garmin rides for context (training load,
  how this ride compares, what to do next).
- plan(): training for today or the rest of the week (the Plan page), as blocks the dashboard turns
  into workouts.

What is sent to Anthropic, with Garmin set up: your last six weeks of Garmin activity summaries and
last week's sleep and HRV summaries. For a ride, also its summary numbers (averages, zones, laps, a
1-minute power / heart-rate profile, the local review's notes, your weight and W/kg if set). For a
plan, also the training log's summary, your FTP, weight, heart-rate zones and best powers, and what
you asked for (days, time, goal, your note).
Not sent: the raw recordings, files, your name or location.

Needs ANTHROPIC_API_KEY in .env (see env.py). Garmin context needs GARMIN_API_KEY
(garmin_rides.py); without it the evaluation covers this ride only.
"""
import importlib.util
import json
import os
from datetime import date, datetime

from garmin_rides import GarminError, GarminRides, same_ride

# Optional: the logger runs without it. Imported when Claude is asked something (in that question's
# own thread): it takes half a second, which every start of the logger would pay.
HAVE_ANTHROPIC = importlib.util.find_spec("anthropic") is not None
MODEL = "claude-opus-5-5"
MAX_SUMMARY_BYTES = 60_000                # a summary is ~5 KB; refuse anything far bigger

SYSTEM = """You are an experienced cycling coach reviewing one indoor ride for the rider who did it.
The rider trains on a smart trainer at home and gets this review on their dashboard right after the ride
(or for a past ride they loaded from a file).

You get JSON with:
- "ride": this ride's numbers, worked out on their computer from 1 Hz data and their FTP: duration,
  average / normalized / best powers, intensity factor (IF), TSS, variability (VI), heart rate,
  time in each power zone, laps, the two halves compared, heart-rate drift (Pw:HR) when it could be
  judged, the workout's targets and misses if one was followed, and a 1-minute profile of power,
  heart rate and cadence. With the rider's weight set it also has weight_kg, W/kg figures and
  their level on Coggan's power profile (ftp_level, best_wkg). Use W/kg to
  judge the efforts; don't advise the rider to lose or gain weight.
- "local_review": the notes the dashboard already shows (ride type, load, drift, pacing, workout).
- "garmin": from the rider's Garmin account (any part may be empty): "activities" = the last six
  weeks of activities, newest first, all sports (TSS / IF only where Garmin had power); "sleep" and
  "hrv" = daily sleep and heart-rate-variability summaries for the last week, as Garmin reports them.
  Use sleep and HRV to judge recovery, and say so when they suggest the rider was tired.
- "training_log" (when the rider's computer has it): "today" = fitness (42-day weighted average of
  daily training load), fatigue (7-day) and form (yesterday's fitness minus fatigue) with its band
  (rested, fresh, neutral, productive, overreaching), and "rides" = the last six weeks of rides on
  the trainer and on Garmin with their load (TSS) and how it was worked out ("how": saved / test /
  fixed FTP, "current" = estimated with today's FTP, "hr" = from heart rate, "garmin" = Garmin's own).
  Use it to judge training load and recovery: it is the rider's own log, prefer it to recounting
  Garmin's activities, and treat estimated loads as rough.

Write the review the rider will read on a phone between sessions:
- Ground every claim in the numbers you were given. Don't invent data, and say so when something
  can't be judged (no heart rate, no recent rides, a short ride).
- Go beyond restating the local review: explain why things happened (pacing, fatigue from recent
  load, heat or fuelling when the data points that way), compare with recent rides when they help,
  and judge the rider's training load across the last days and weeks.
- Be specific and practical, like a coach talking to an athlete: numbers in watts, bpm, minutes.
- Plain language, short sentences. No medical advice; suggest seeing a professional only for
  real warning signs.
- Write in the same language as the rider's activity names in "garmin" if they are clearly not English;
  otherwise English."""

SCHEMA = {
    "type": "object",
    "properties": {
        "headline": {"type": "string", "description": "One sentence verdict on the ride, under 20 words."},
        "verdict": {"type": "string", "enum": ["great", "good", "mixed", "tough"],
                    "description": "Overall: how well the ride went for its purpose."},
        "went_well": {"type": "array", "items": {"type": "string"}, "description": "2 to 4 short points."},
        "to_improve": {"type": "array", "items": {"type": "string"}, "description": "1 to 3 short points."},
        "load": {"type": "string", "description": "2 to 3 sentences on recent training load and recovery, using the recent rides when given."},
        "next_session": {"type": "string", "description": "A concrete suggestion for the next ride: type, duration, targets in watts or zones."},
    },
    "required": ["headline", "verdict", "went_well", "to_improve", "load", "next_session"],
    "additionalProperties": False,
}


PLAN_SYSTEM = """You are an experienced cycling coach planning indoor sessions for one rider, on a smart
trainer at home, for the days they ask about. You plan from their training load and health data. The
dashboard turns your blocks into a workout that the trainer can follow, so the numbers must be exact.

You get JSON with:
- "now": the date, weekday and time where the rider is.
- "days": the days to plan, in order. "can_ride" false: the rider can't ride that day.
- "request": "minutes" = the longest one session may take, warm-up and cool-down included; "goal" = what
  the rider trains for; "note" = their own words on how they feel or what they want (may be empty).
- "rider": "ftp_w", "ftp_set" (false: the rider never set an FTP, it is only a default), "ftp_tests" (their
  latest results), "best_power_w" (best average powers of the last six weeks), weight and heart-rate zones
  when set.
- "training_log" (null when it couldn't be read): "today" = fitness (42-day weighted average of daily
  training load), fatigue (7-day) and form (yesterday's fitness minus fatigue) with its band (rested, fresh,
  neutral, productive, overreaching); "weeks" = load (TSS), minutes and rides per week, Monday to Sunday,
  the last one being this week so far; "rides" = the last six weeks of rides with their load and how it was
  worked out ("current" and "hr" are rough estimates).
- "garmin" (any part may be empty): "activities" = the last six weeks in all sports, "sleep" and "hrv" =
  daily summaries for the last week, as Garmin reports them. Rides here can also be in training_log: count
  them once.

How to plan:
- First judge how ready the rider is today: form, the load of the last days, sleep and HRV against their own
  usual level, and their note. Health comes before the goal: with poor sleep, low HRV, an overreaching form
  or a note about being tired, plan easier than the goal asks for, or rest.
- When the note mentions illness, fever, chest pain, dizziness or an injury, plan rest and suggest seeing a
  professional. Give no other medical advice, and don't advise the rider to lose or gain weight.
- Use only the numbers you were given. When sleep, HRV or the training log is missing, say so and plan with
  more care. Never make up a value.
- Give exactly one entry per date in "days", in the same order. A day with "can_ride" false is rest. Rest is
  also a good plan on a day the rider could ride, when they need it.
- Keep hard sessions apart, with an easy or rest day between them, and count what was already ridden,
  today included. Build the week's load gently from the recent weeks.
- When "ftp_set" is false, or the best powers don't fit the FTP, keep the targets careful and say so in "advice".

Blocks of a session, in riding order (no blocks on a rest day):
- "warmup" and "cooldown": "seconds", "from_pct" to "to_pct". Start every session with a warm-up and end it
  with a cool-down.
- "steady" and "recovery": "seconds" at "from_pct".
- "intervals": "repeats" times "on_seconds" at "on_pct", then "off_seconds" at "off_pct".
- "free": "seconds" with no target.
- Power is a whole number in % of FTP (90 = 90 %), at most 200. Above 120 only for efforts of 3 minutes or less.
- "cadence_rpm" only when cadence is the point of the block. Set every field a block doesn't use to 0.
- All blocks together, with every repeat, take no longer than "minutes".

Write for a phone: plain language, short sentences, numbers in watts, bpm, minutes. Use the language of the
rider's note, or of their activity names when there is no note, if it is clearly not English; otherwise English."""

_int = {"type": "integer"}
PLAN_SCHEMA = {
    "type": "object",
    "properties": {
        "readiness": {"type": "string", "enum": ["rest", "easy", "normal", "hard"],
                      "description": "What the rider's body is ready for today."},
        "headline": {"type": "string", "description": "One sentence on today or the week, under 20 words."},
        "health": {"type": "string", "description": "2 to 3 sentences: what training load, sleep and HRV say, with the numbers used and what was missing."},
        "days": {"type": "array", "items": {
            "type": "object",
            "properties": {
                "date": {"type": "string", "description": "YYYY-MM-DD, one of the dates asked for."},
                "effort": {"type": "string", "enum": ["rest", "easy", "moderate", "hard"]},
                "name": {"type": "string", "description": "Short name, like 'Sweet spot 3 x 10 min' or 'Rest day'."},
                "why": {"type": "string", "description": "1 to 2 sentences: why this, on this day."},
                "blocks": {"type": "array", "items": {
                    "type": "object",
                    "properties": {
                        "kind": {"type": "string", "enum": ["warmup", "steady", "intervals", "recovery", "cooldown", "free"]},
                        "seconds": _int, "from_pct": _int, "to_pct": _int, "repeats": _int, "on_seconds": _int,
                        "on_pct": _int, "off_seconds": _int, "off_pct": _int, "cadence_rpm": _int},
                    "required": ["kind", "seconds", "from_pct", "to_pct", "repeats", "on_seconds", "on_pct",
                                 "off_seconds", "off_pct", "cadence_rpm"],
                    "additionalProperties": False}},
            },
            "required": ["date", "effort", "name", "why", "blocks"],
            "additionalProperties": False}},
        "advice": {"type": "string", "description": "1 to 2 sentences: what to watch for, and when to swap a session for rest."},
    },
    "required": ["readiness", "headline", "health", "days", "advice"],
    "additionalProperties": False,
}
MAX_PLAN_DAYS = 7


def plan_dates(payload):
    """The dates a plan is asked for, or CoachError when they aren't 1 to 7 different days."""
    days = payload.get("days") if isinstance(payload, dict) else None
    try:
        dates = [date.fromisoformat(d["date"]).isoformat() for d in days]
    except (TypeError, KeyError, ValueError):
        dates = []
    if not 0 < len(dates) <= MAX_PLAN_DAYS or len(set(dates)) != len(dates):
        raise CoachError("No days to plan.")
    return dates


class CoachError(Exception):
    """Something the rider can act on (shown on the dashboard)."""


UNREADABLE = "Claude's answer couldn't be read. Try again."


def _dict(v):
    return v if isinstance(v, dict) else None


class Coach:
    def __init__(self, garmin: GarminRides | None = None, client=None):
        self.garmin = garmin if garmin is not None else GarminRides()
        self._client = client

    def available(self):
        return HAVE_ANTHROPIC and bool(os.environ.get("ANTHROPIC_API_KEY") or self._client)

    def status(self):
        return {"claude": self.available(), "garmin": self.garmin.configured(), "model": MODEL}

    def client(self):
        if self._client is None:
            if not HAVE_ANTHROPIC:
                raise CoachError("The anthropic package is missing: run uv sync.")
            if not os.environ.get("ANTHROPIC_API_KEY"):
                raise CoachError("Add ANTHROPIC_API_KEY to the .env file, then restart the logger.")
            import anthropic
            self._client = anthropic.Anthropic()
        return self._client

    def garmin_context(self, ride_start=None):
        """Recent Garmin activities (without this ride itself), sleep and HRV.
        Returns (context, note): note says why there is none, for the dashboard."""
        empty = {"activities": [], "sleep": [], "hrv": []}
        if not self.garmin.configured():
            return empty, "Garmin not set up"
        try:
            ctx = self.garmin.context()
        except GarminError as e:
            return empty, str(e)
        acts = [r for r in ctx.get("activities", []) if not same_ride(r, ride_start)][:15]
        return {**ctx, "activities": acts}, None

    def evaluate(self, payload):
        """payload: {"ride": {...}, "local_review": {...}} from the dashboard. Blocking (run it
        in a thread). Returns {"review": {...}, "recent": [...], "garmin_note": str | None}."""
        if not isinstance(payload, dict) or not isinstance(payload.get("ride"), dict):
            raise CoachError("No ride to evaluate.")
        self.client()                           # no key: say so before asking Garmin
        garmin, note = self.garmin_context(payload["ride"].get("start"))
        data = {"ride": payload["ride"], "local_review": payload.get("local_review"), "garmin": garmin,
                "training_log": _dict(payload.get("training_log")),
                "today": datetime.now().strftime("%Y-%m-%d %A")}
        review, model = self._ask(SYSTEM, SCHEMA, data, effort="low", declined="Claude declined to review this ride.")
        return {"review": review, "recent": garmin["activities"], "garmin_note": note, "model": model}

    def plan(self, payload):
        """payload: {"days": [{"date", "can_ride", ...}], "request", "rider", "training_log"} from the Plan
        page. Blocking, like evaluate(). Returns {"plan": {...}, "used": {...}, "garmin_note", "model"}.
        The dashboard checks every block before it can be ridden (dashboard/src/plan/plan.ts)."""
        dates = plan_dates(payload)
        self.client()
        garmin, note = self.garmin_context()
        data = {"now": datetime.now().strftime("%Y-%m-%d %A %H:%M"), "days": payload["days"],
                "request": _dict(payload.get("request")), "rider": _dict(payload.get("rider")),
                "training_log": _dict(payload.get("training_log")), "garmin": garmin}
        plan, model = self._ask(PLAN_SYSTEM, PLAN_SCHEMA, data, effort="medium", declined="Claude declined to plan this.")
        by_date = {}
        for d in plan["days"]:                  # only the days asked for, once each, in order
            by_date.setdefault(d["date"], d)
        days = [by_date[d] for d in dates if d in by_date]
        if not days:
            raise CoachError(UNREADABLE)
        return {"plan": {**plan, "days": days}, "used": {k: len(garmin[k]) for k in ("activities", "sleep", "hrv")},
                "garmin_note": note, "model": model}

    def _ask(self, system, schema, data, effort, declined):
        """One question to Claude, answered as JSON in `schema`: (answer, model). CoachError when it can't be."""
        client = self.client()
        import anthropic                        # its errors, below (client() says so if it's missing)
        try:
            resp = client.beta.messages.create(
                model=MODEL,
                max_tokens=16000,
                system=system,
                output_config={"effort": effort, "format": {"type": "json_schema", "schema": schema}},
                betas=["server-side-fallback-2026-07-01"],
                fallbacks="default",
                messages=[{"role": "user", "content": json.dumps(data, separators=(",", ":"))}],
            )
        except anthropic.AuthenticationError:
            raise CoachError("Anthropic refused the API key: check ANTHROPIC_API_KEY in .env.") from None
        except anthropic.PermissionDeniedError:
            raise CoachError("This API key can't use the model. Check your Anthropic account.") from None
        except anthropic.RateLimitError:
            raise CoachError("Too many requests to Claude right now. Try again in a minute.") from None
        except anthropic.APIStatusError as e:
            raise CoachError(f"Claude returned an error ({e.status_code}). Try again later.") from None
        except anthropic.APIConnectionError:
            raise CoachError("Couldn't reach Claude: check the internet connection.") from None
        if resp.stop_reason == "refusal":
            raise CoachError(declined)
        if resp.stop_reason == "max_tokens":
            raise CoachError("Claude's answer was cut short. Try again.")
        text = next((b.text for b in resp.content if b.type == "text"), None)
        try:
            return json.loads(text or ""), resp.model
        except ValueError:
            raise CoachError(UNREADABLE) from None
