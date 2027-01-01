# bike-dashboard

A live training dashboard for a ThinkRider X2Max (or any FTMS / Cycling Power smart trainer).
The page itself connects to the trainer over Bluetooth and records the ride, in **Chrome or Edge**
(Safari and Firefox can't use Bluetooth). A small logger next to it saves every second to `rides/`,
keeps the Mac awake, holds the Claude and Garmin keys and shows the ride on your phone.

## Folders

```
Start X2Max.command   double-click to start (macOS); Start X2Max demo.command: no trainer
.env.example          the optional keys: copy it to .env and fill them in
scripts/              start.sh: update, install, build if needed, then start the logger
logger/               the helper next to the dashboard: no Bluetooth, no ride maths
                      thinkrider_logger.py: the script you run: options, start and stop
                      hub.py: which tab runs the ride, and passing it on to disk and other screens
                      ride_files.py: the files of each ride; settings_store.py: what's kept in config/
                      web_server.py: the dashboard page, its feed and commands; web_access.py: who may use it
                      browser.py: opens Chrome or Edge; keep_awake.py; paths.py: file locations; ports.py
                      coach.py: Ask Claude and the Plan page's question; garmin_rides.py: Garmin Personal API; env.py: .env keys
                      training_log.py: one summary per ride in rides/, for the training log
dashboard/            dashboard.html (built, served by the logger) and its React + TypeScript source in src/
  src/app.tsx         puts the pages together: the ride's state, start / lap / pause / finish, keys
  src/header/         header: device pills, ride buttons, the countdown before Start
  src/live/           Live page: number tiles, ride totals, laps, the strip with Download and Send
  src/engine/         the one engine of both builds: Web Bluetooth, packets, the 1 Hz recording,
                      trainer control (FTMS and Tacx FE-C), the FTP test, the .FIT writer
  src/devices/        Devices page and the notice about which browser to use; src/settings/: Settings page
  src/ui/             small pieces every page's buttons share
  src/types/          the engine's feed (feed.ts) and the workout model (workout.ts)
  src/workout/        workout files: reading .zwo / .erg / .mrc, step targets, the countdown to a change (changes.ts), off-target beep
  src/control/        Trainer control band: grade slider, ERG, workout grades
  src/ftp/            FTP test: start button, test band, result and saved results
  src/util/           ride maths: zones, NP, TSS, lap stats
  src/review/         Ride review, its summary for Claude and Ask Claude
  src/voice/          spoken cues: what to say when (cues.ts), the browser's voice (speak.ts), Settings › Voice
  src/plan/           Plan page (#plan): today's or this week's training, written by Claude (coach.py)
  src/import/         reading ride files (.fit / .tcx / .gpx / CSV) for a review
  src/stats/          Stats page (#stats): every number of a ride and how precisely it followed its workout
  src/route/          Routes page (#route): a GPX route the trainer follows, its elevation profile and where you are
                      race.ts, race-view.tsx: your best time as a ghost (kept by engine/climb-times.ts)
  routes/             the famous climbs: drop their GPX files here and run pnpm routes (scripts/route-presets.mjs)
  src/past/           Past rides page (#rides): the training log and every ride, pick one to review
  src/log/            training log: ride load, fitness / fatigue / form, efficiency, power curve, their charts
  src/backend/        which build this is (mode.ts), the one way the pages talk to the engine (api.ts)
                      and this tab's link to the logger (helper.ts)
  web-dist/           index.html, the website build (pnpm build:web; not committed)
  test/               dashboard tests: unit/ (Vitest), components/ (React Testing Library), e2e/ and
                      e2e-web/ (Playwright: the logger's build, the website build)
.github/workflows/    pages.yml: publishes the website build to GitHub Pages on a push to main
tests/                logger tests (pytest); helpers/ has a stand-in for the engine tab and an HTTP client
workouts/             test workouts: power, heart rate, cadence and speed targets (load them in Settings)
rides/                your recordings, one folder per run (not committed)
config/               ftp_tests.json (FTP test results), climb_times.json (your times on routes),
                      trainer.json (climb feel), workout.json (loaded workout),
                      devices.json (the trainer / HR device used last),
                      training_log.json (ride summaries, rebuilt from rides/ when missing),
                      phone_token (the key in the --phone link),
                      kept on this computer (not committed)
```

New code goes in the folder it belongs to; a new dashboard feature gets its own folder in
`dashboard/src/`.

## Run it

You need [uv](https://docs.astral.sh/uv/) (and [pnpm](https://pnpm.io/) only if you change the
dashboard's code).

| | macOS, no typing | Terminal (macOS / Linux) |
|---|---|---|
| Ride with the trainer | double-click **`Start X2Max.command`** | `scripts/start.sh` |
| Try it without the trainer | double-click **`Start X2Max demo.command`** | `scripts/start.sh --demo` |
| Also on your phone (same Wi-Fi) | set `EXTRA_ARGS="--phone"` in `Start X2Max.command` | `scripts/start.sh --phone` |

Each of these:

1. **gets the latest code** (`git pull`, only on `main` with no local changes; `--no-update` skips it),
2. **installs the Python packages** (`uv sync`),
3. **rebuilds the dashboard** if you changed `dashboard/src` (with pnpm; `--rebuild` forces it),
4. **tells you which optional features are off** because a key is missing from `.env`
   ([Ask Claude, the Plan page and Garmin](#dashboard); `.env.example` is the file to copy),
5. **starts the logger on a free port** and opens the dashboard in Chrome, or Edge if there is no
   Chrome (whatever your default browser is).

The dashboard is on http://localhost:8000. If another program already uses port 8000 (a Docker
container, say, which shows `{"detail":"Not Found"}`), the logger takes the next free port and
prints it: `Dashboard: http://localhost:8001`. Settings saved in the browser (FTP, weight)
belong to the address, so they start fresh on a new port.

**Keep the dashboard tab open while you ride: it is what records.** It may be behind other windows
or tabs. The browser asks before closing it mid-ride. If it closes anyway, every second so far is
saved: open the dashboard again, connect the trainer and the ride carries on. If the logger stops,
the tab keeps recording and hands over the whole ride when the logger is back.

A Terminal window shows the log; leave it open. To stop, use **Settings > Stop logger**, close
the window or press Ctrl+C (a ride in progress is saved either way). If Finder says a
`.command` file can't be opened, right-click it > Open once.

While the logger runs, the Mac doesn't go to sleep on its own (it runs `caffeinate`; closing the
lid still sleeps it; `--allow-sleep` turns this off), and while the dashboard page is open the
screen stays on too. The phone's screen can't be kept on this way over plain `http://`.

**On your phone** (`--phone`): the logger prints a link with a key in it,
`On your phone (same Wi-Fi): http://192.168.1.19:8000/?k=...`. Open that exact link on the phone
once; it then remembers the key, so later visits to `http://192.168.1.19:8000` just work. Without
the key, other devices on the network can't see or control the ride (on a gym or café Wi-Fi,
anyone could otherwise set your trainer's power). The Mac's own browser never needs it. The key is
kept in `config/phone_token`; delete that file and restart to make a new one (old links stop working).

Any other option goes straight to the logger (`scripts/start.sh --help` lists them all), and
`uv run logger/thinkrider_logger.py` still works on its own if you'd rather skip the checks.

## The website (no install)

The same dashboard also runs as a plain web page that connects to the trainer itself, with no logger
and nothing to install: **https://shimodasd.github.io/bike-dashboard/**. It's meant for riders who
don't have this repo, such as a friend with a Tacx.

1. Open the link in **Chrome or Edge** on a computer or an Android phone. Safari and iPhone can't
   connect to Bluetooth devices from a web page.
2. **Devices** › **Connect trainer**: the browser lists nearby trainers; pick it and press Pair. Do the
   same for a heart-rate strap or a watch broadcasting heart rate (optional). See
   [below](#connect-your-trainer-and-heart-rate-device).
3. **Start**, ride, **Finish**, then **Send to Strava**: it downloads the `.FIT` and opens Strava's
   upload page.

Trainer control (climbs and ERG), workouts, the FTP test, laps, pause, heart-rate zones and the ride
review work as on the Mac. FTP, weight, climb feel and FTP results are kept in that browser. The ride in
progress is kept there too: if the tab closes mid-ride, it comes back finished, ready to resume or
download. What needs the Mac isn't there: Ask Claude, the Plan page, Garmin rides and keeping the
computer awake with `caffeinate` (the screen still stays on while the page is open).
`?demo` at the end of the address rides a simulated trainer and watch.

It is built from the same source (`pnpm build:web`, see [Dashboard](#dashboard)) and published by
`.github/workflows/pages.yml` on every push to `main` that changes `dashboard/`.

## Connect your trainer and heart-rate device

Press **Connect trainer** on the dashboard (or click the status pills at the top, **Devices**), in the
Chrome or Edge tab on the computer. The browser shows a list of nearby trainers: pick the X2Max and
press Pair. Do the same with **Connect heart rate** for the Forerunner or a strap. The first time,
macOS asks if Chrome may use Bluetooth: allow it (System Settings › Privacy & Security › Bluetooth).

Browsers only connect after a click, so you do this again each time the page is opened or
reloaded. While the page stays open, a device that drops out is reconnected by itself, and the ride
timer waits for the trainer. **Disconnect** during a ride asks you to click twice.

One tab runs the ride. A second tab or the phone shows the same ride and its buttons work, except
**Connect**. If the tab that runs the ride closes, another Chrome or Edge tab on the computer takes over,
and you connect the trainer there. The dashboard only listens unless you turn on **Trainer control** (below).

**Tacx Flow Smart** (and other Tacx smart trainers): shows up in the trainer list
(name `Tacx Flow …`). Climb simulation and ERG use FTMS when its firmware has it (update it
once with the Tacx Training app), and otherwise Tacx's own FE-C over Bluetooth
(`dashboard/src/engine/packets.ts`). Close the Tacx app before connecting here. It is a
wheel-on trainer, so check the tyre pressure and roller pressure the same way every ride, and
expect it to top out around 6 % of real grade feel (about 800 W).

## Simulate climbs (Trainer control)

The **Trainer control** switch under the ride strip lets the dashboard drive the trainer over
FTMS, the same standard control Zwift uses. It is off every time the page opens.

- **Climb**: pick a grade with the quick buttons (0, 3, 6, 10 %), the slider (−5 to 15 %),
  − / + or the <kbd>−</kbd> <kbd>+</kbd> keys. The trainer gets harder or easier like a real hill.
- **ERG**: the trainer holds a target power whatever your cadence.
- **Workouts**: a `.zwo` step can carry `Grade="6"` (or `OnGrade` / `OffGrade` on `IntervalsT`);
  with control on, each step sets the grade when it starts. In ERG mode the step's power target
  is sent instead. Try `workouts/climb-repeats.zwo`.
- **Climb feel** (in the Trainer control band on Live once control is on, with − / +): *Trainer difficulty* sends a share of the grade to the trainer,
  like Zwift's setting (100 % = the real grade, 50 % = a 10 % climb feels like 5 %). Under
  *Rolling and wind resistance* you can change the rolling resistance (0.004, road tyres) and the wind resistance
  (0.51 kg/m, what Zwift and most FTMS apps send) that go with every grade. Changes apply at once,
  mid-climb too, and the logger remembers them in `config/trainer.json`. The ride still records
  the road grade you picked.
- **Safety**: the grade goes back to 0 % on Finish, when the trainer disconnects and when the
  logger stops (control is then handed back). Closing the tab drops the connection, which releases the trainer too. If Zwift or the ThinkRider app takes the trainer,
  control turns itself off and the dashboard says so.

The grade is saved in `session_1hz.csv` (`grade_pct`). `--demo` simulates it too: speed drops on a
climb and ERG holds the power.

Command line, if you prefer:

```bash
uv run logger/thinkrider_logger.py            # save rides + open the dashboard
uv run logger/thinkrider_logger.py --demo     # simulated ride, no trainer needed
uv run logger/thinkrider_logger.py --host 0.0.0.0   # view from a phone/tablet on the same Wi-Fi (open the link it prints)
```

Close Zwift / the ThinkRider app first: the trainer usually allows only one Bluetooth connection.

Press **Start** on the dashboard to begin recording and **Finish** to end the ride
(press it twice, at least half a second apart, so a stray click or a double tap can't end
it). Ended too soon? **Resume ride** on the finished screen carries on with the same ride and
writes the .FIT again. **Pause** (or <kbd>P</kbd>) stops the ride timer mid-ride: nothing is
recorded, so averages, distance and calories skip the stop, a loaded workout waits at the
same point of its step and the off-target beep stays quiet. **Resume** carries on; the .FIT
marks the pause so Strava shows the right moving time. Before Start the dashboard shows live numbers but saves nothing.

Each run is saved to `rides/x2max_YYYYMMDD_HHMMSS/`: `session_1hz.csv` (with your weight and FTP in
each row), `workout.json` if you followed one, `raw_packets.csv` (every Bluetooth packet as hex) and
`ride_<date>_<time>.fit` (one per ride). Ctrl+C in the middle of a ride still saves the `.fit`, as long
as the dashboard is open. To get a `.fit` from any saved ride, open it in **Past rides** and press
**Download .FIT**.

Tests: see [Testing](#testing).

## Heart rate from a Garmin watch (Forerunner 165)

The dashboard connects to the watch as a second Bluetooth device, next to the trainer,
and reconnects by itself if it drops. Watch heart rate takes priority over any heart
rate the trainer reports.

1. On the watch, turn on **Broadcast Heart Rate**: hold UP > Settings > Sensors &
   Accessories > Wrist Heart Rate > Broadcast Heart Rate (or add the Broadcast Heart
   Rate control to the controls menu). The exact menu names can vary a little by
   firmware.
2. On the dashboard open **Devices**, press **Connect heart rate** and pick the Forerunner.
   The header shows `HR · <device>` once it's connected.

The watch accepts one Bluetooth heart-rate connection at a time, so close Zwift or other
apps that might grab it.

## Strava and Garmin Connect

The `.fit` file is a standard cycling / indoor-cycling activity (power, cadence, speed,
distance, heart rate, laps). After **Finish**, click **Send to Strava** or **Send to
Garmin Connect**: it downloads the `.fit` and opens the site's upload page in a new tab,
where you drag the file in (Strava: [strava.com/upload/select](https://www.strava.com/upload/select),
Garmin: Import Data). There is no automatic upload: Strava's API needs a paid subscription.

## Dashboard

`dashboard/dashboard.html` is served by the script at http://localhost:8000 (or the next free port). It shows power
(3 s), cadence, speed, heart rate, power zones, NP / IF / TSS, W/kg, laps and live
power / cadence / HR / speed charts. While recording it shows a red REC strip and frame;
after Finish it shows the ride's summary and a **Ride review**: what kind of ride it was
(from IF), the load and how long recovery usually takes (from TSS), where the time went by zone,
heart-rate drift against power on steady rides, pacing, how much of a workout was on target and
which steps missed, and a hint when a best 20 min says your FTP is set too low. It is worked
out in the browser from the ride, your FTP and the loaded workout; nothing is sent anywhere.
**Past rides** (on the Preview strip, or Settings › Past rides; the page is `#rides`) starts with your
**training log**, worked out from every ride recorded here and, with `GARMIN_API_KEY` set, your Garmin
bike rides outdoors (a Garmin ride that is one of these, uploaded, counts once):

- **Fitness, fatigue and form today**, with what they mean (fresh, neutral, building, overreaching).
  Fitness is your daily training load (TSS) averaged over about six weeks, fatigue over the last
  week, and form is yesterday's fitness minus fatigue.
- **The last 90 days** as a chart (hover or use the arrow keys for any day, or **Show as table**).
- **Efficiency**: watts per heartbeat (normalized power ÷ average heart rate), ride by ride, and its six-week
  average against the six weeks before. More power at the same heart rate means better aerobic fitness. Harder
  rides always score higher, so it only compares steady trainer rides of 20 minutes or more within 10 bpm of your
  usual heart rate; the table lists the others and why. It needs 3 such rides in six weeks.
- **Power curve**: your best 5 s, 1 min, 5 min, 20 min and 60 min in the last 6 weeks and ever. When
  your best 20 minutes says your FTP is set too low, it offers **Use** (nothing changes until you press it).

A ride's load comes from its normalized power and FTP. Every ride now saves the FTP it was ridden
with; for older rides pick **FTP for older rides**: from your FTP test history (the result in effect
that day, else today's FTP, marked *est.*) or one you choose. Rides without power use heart rate and
your threshold heart rate (Settings › Heart rate zones; 90 % of max if only that is set), Garmin rides
Garmin's own TSS. Rides under 5 minutes and `--demo` rides are left out. The logger reads `rides/`
once and keeps a summary per ride in `config/training_log.json`.

Under it, **Rides** lists them all, newest first: pick one for the same review as a finished ride
(the logger downloads a Garmin ride's original `.fit`), or **Download .FIT** for a ride recorded here. Or open **Or review a ride file from this
computer** and pick a `.fit` (this logger, Garmin, Wahoo, Zwift, Strava's Export original), a `.tcx`,
a `.gpx` with power, or this logger's `session_1hz.csv`. Files are read in the browser and nothing
is saved; the trainer doesn't need to be on. The website build has no logger, so it has no training
log, only the file review.
**Ask Claude for a coach's review** (under the Ride review, optional) sends the ride's summary to
Claude, with your last six weeks of Garmin activities and last week's sleep and HRV when Garmin is set
up, and your training log (fitness, fatigue, form and the last six weeks of rides), and shows a coach's take: what went well, what to work on, your training load and the next
session. Nothing is sent until you press it. Each review is paid for with your API key, so the
logger runs one at a time and at most 20 an hour. Set it up in a `.env` file in the repo root (gitignored):

```bash
cp .env.example .env              # then fill in the keys you have
```

- `ANTHROPIC_API_KEY`: from [console.anthropic.com](https://console.anthropic.com)
- `GARMIN_API_KEY` (optional): from [connect.garmin.com](https://connect.garmin.com/app/settings/personalApiToken)

Restart the logger after editing it. `uv run logger/garmin_rides.py` shows what Garmin returns. Keys: `S` start, `L` lap, `F` twice to
finish, `Esc` closes Devices / Settings. FTP, weight, workout, CSV export and **Clear all
data** (only between rides) are under **Settings**; **Clear** is also on Live, next to **Resume ride**, once a ride is finished (press it twice); FTP,
weight and chart window are remembered in the browser.

**Plan** (`#plan`, needs the `ANTHROPIC_API_KEY` above) asks Claude for **today's training or the rest of this
week** (today to Sunday). Pick how long a ride may take, a goal and, for a week, the days you can ride, and
add a note about how you feel. Claude gets your training log (fitness, fatigue, form, load per week and
the last six weeks of rides), your FTP, FTP tests, best powers, weight and heart-rate zones and, with
`GARMIN_API_KEY`, your Garmin activities and last week's sleep and HRV. Without Garmin a plan can't see
sleep or HRV, and says so. Nothing is sent until you press the button, and plans count towards the
same 20 questions an hour.

The plan says how ready you are and why, then gives each day a session or rest. The dashboard checks every
session (nothing above 200 % of FTP, the workout builder's limits) and works out its time and load itself.
**Use this workout** loads it for the next ride, like a file; **Save for later** puts it under
Training › Saved workouts, where you can edit it. The plan stays in the browser that asked for it. It can
be wrong and is not medical advice.

**Settings > Heart rate zones** sets zones in bpm, next to the power zones: 5 zones from max
heart rate (60 / 70 / 80 / 90 %, as on a Garmin watch) or Joe Friel's 7 cycling zones from
threshold heart rate (LTHR). Any zone's first bpm can be changed by hand. The Heart rate tile
shows the zone you are in, and Live, the finished ride and Past rides show time in heart-rate
zone (rides with heart rate but no power too).

The big numbers update on every reading the trainer sends (a few times a second), within
a few milliseconds; recording and the charts stay at one sample per second. **Settings >
Power number** switches between instant power and a 3 s / 5 s average. **Live updates**
is instant on a computer and capped at 2 updates a second on a phone or tablet to save
its battery (change it there).

### Routes: ride a climb and race yourself

**Routes** loads a GPX file with elevation (from Strava, Komoot, RideWithGPS or Garmin Connect). The route starts
with the ride, and with **Trainer control** on in Climb the trainer follows its grades. Your place on the road comes
from a virtual speed worked out from your power, your weight and the grade, or from the trainer's own speed.

Reach the end and your time is saved under **Your times** (the 10 fastest per route). From then on your best ride goes
along as a ghost: a hollow dot on the profile on Live and Routes, and `12 s ahead of your best` or `1:05 behind your
best` next to the grade. At the top it says how much faster or slower you were. **Start the route again from here**
starts another run in the same ride. Pauses don't count, and times with the virtual speed and with the trainer's speed
are kept apart. They are in `config/climb_times.json` (on the website, in that browser).

### Spoken cues

**Settings › Voice › Speak on this device** reads the ride out loud, so you don't have to look: each
workout step as it starts (`Step 4 of 10. 3 minutes, 280 watts, 95 rpm.`), `30 seconds. Next: …`
before it ends, `3, 2, 1` before a target changes, halfway and workout complete, your lap time and power
when you press Lap, a ride summary every 10 minutes, Paused / Resumed / Ride finished, and the FTP
test's coaching. Off target, it says `Up 20 watts` or `Ease off 15 watts` in place of the beep, with
the same 7 s / 15 s rule. It uses the browser's own voice (a voice on this computer is picked first,
so it works offline). It is off by default and set per browser: turn it on where the speaker is, not
on both the laptop and the phone. Each line is said once, when it happens: a reload mid-ride doesn't
repeat it, and a step change cuts off a stale line.

### FTP test

**Start FTP test** (on the Preview strip, or **Settings > FTP test**) starts a ride that guides
you through the classic 20-minute test, about 55 min in all: 10 min warm-up (50 to 70 % FTP),
5 min hard, 10 min easy, **20 min as hard as you can hold**, 10 min cool-down. A band at the top
counts down to the 20 minutes, then shows the 20-minute average so far and the FTP it gives.
**Hide FTP numbers** hides those two (ride by feel); the choice is remembered in the browser.
FTP = 95 % of the 20-minute average (seconds at 0 W count). The test's steps take the place of a
loaded workout while it runs. With **Trainer control** in ERG mode, the trainer holds the warm-up
and easy targets and switches to Climb at 0 % for the hard efforts, so you set the power.

When the 20 minutes end the result is saved on this computer in `config/ftp_tests.json`, so every
browser and phone sees it. The band then asks **Use 249 W** or **Keep**: FTP changes only if you
press Use. Finishing before the 20 minutes end saves nothing (**Resume ride** carries on with the
test). **Settings > FTP test** lists past results, newest first, with **Use** and **Delete**.
`--demo` keeps its results in memory only.

The band also coaches the test as it goes: what each step is for, a starting pace for the 20
minutes (your current FTP ÷ 0.95), steady pacing in the middle and when to push at the end. The
result explains what the number means (power you can hold for about 35 to 50 minutes; 95 % reads
a little high for many riders) and when to test again (4 to 8 weeks). **Settings > FTP test > How
to get a good test** has the full checklist: rested, fed, a fan, the same setup every time.

### Workouts

**Settings > Workout > Load workout** reads a Zwift `.zwo`, an `.erg` (watts) or an `.mrc`
(% FTP) file. A band above the big numbers then shows the current step, its target power,
cadence, heart rate and/or speed, time left, the next step and a profile of the whole
workout. The workout starts with **Start** and follows the ride timer.

In the last 10 s before a target changes, a bright bar in the band counts down and says what changes:
`5  Speed 25 → 28 km/h  Cadence 85 → 100 rpm`. It covers power, grade, speed, heart rate and cadence, with a tick
at 3, 2 and 1 and a longer tone at the change (with spoken cues on, the voice counts instead). A step under
20 s counts down only in its second half, and a step with the same targets as the one before doesn't. Pick 5, 10 or
15 s, or turn it off, under **Training > Workout**; the beep checkbox there also turns off the ticks.

When power is more
than 7 % (at least 10 W) off the target, cadence more than 8 rpm off, or heart rate more
than 5 bpm off (checked from 30 s into a step, since heart rate is slow to follow), or speed
more than 2 km/h off, the band turns
yellow right away. If it stays off for more than 7 s without a break it beeps: two rising
beeps for too low, one falling beep for too high. Getting back on target resets those 7 s. It
beeps at most once every 15 s, and not in the first 8 s of a step. Turn the beep off or test it
under **Settings > Workout**. The Power tile shows how far you are off the target in big
numbers (`↓ +23 W ease off`), and any tile whose target is missed gets an amber frame. With a
power target the Power number is at least a 3 s average, the same number the band and the beep
use. The logger keeps the loaded workout (`config/workout.json`), so a phone on the same Wi-Fi
follows the same steps as the laptop and it is still there after a restart. Its targets are
drawn on the power chart in the colour of their zone.

Heart-rate targets are an extra `.zwo` attribute (Zwift ignores it): `HeartRate="140"` on a
step, or `OnHeartRate` / `OffHeartRate` on `IntervalsT`; speed the same way with `Speed="30"`
(km/h) or `OnSpeed` / `OffSpeed`. Cadence uses Zwift's own
`Cadence` attribute. Four test workouts are in `workouts/`:

- `power-sweet-spot.zwo` (18 min): power steps in % FTP, 3 x 3 min at 90 %.
- `heart-rate-zones.zwo` (18 min): hold 110 / 130 / 115 / 145 / 115 bpm. Edit the numbers to your zones.
- `cadence-drills.zwo` (16 min): 70 to 110 rpm blocks at an easy effort.
- `speed-steps.zwo` (16 min): 24 to 33 km/h steps. Trainer speed depends on gear, so adjust.

It is a React app written in TypeScript (strict) in `dashboard/`, compiled into the single self-contained
`dashboard/dashboard.html` (works offline, no CDN). The built file is committed, so you only
need Node.js 26 (the current LTS, pinned in `.nvmrc`; `nvm use` picks it up) and
[pnpm](https://pnpm.io/) 12 if you change the dashboard (pnpm 10 can't switch to it by itself: run
`pnpm self-update 12.31.0` once, outside this folder):

```bash
cd dashboard
pnpm install
pnpm typecheck       # tsc --noEmit, strict
pnpm build           # rewrites dashboard/dashboard.html
pnpm build:web       # the website: dashboard/web-dist/index.html (Bluetooth in the browser)
```

Both builds run the same pages and the same engine (`src/engine/`) in the tab. In the logger's build
`src/backend/helper.ts` also sends the ride to the logger; the website build keeps it in the browser, and
`WEB` (`src/backend/mode.ts`) hides what needs the Mac.

esbuild strips the types without checking them, so run `pnpm typecheck` before a build.

**How the page and the logger talk** (`src/backend/helper.ts`, `logger/hub.py`). Every tab opens `GET /events`
(Server-Sent Events; `?live=2` caps `live` at 2/s). The logger makes the first tab on this computer
that has Bluetooth the engine tab: its `engine` event carries the saved settings and the ride so far.
The engine tab sends what happens with `POST /engine/push` (`init`, `sample`, `laps`, `status`, `live`,
`preview`, `raw`, `save`, `reply`) and the finished file with `POST /engine/fit`. The logger writes it to
disk and passes it on to the other screens, in the shapes of `src/types/feed.ts`. If a second is missing
it answers 409 and the tab sends the whole ride; if the disk is full it answers 507 and the tab tries again. A button pressed on another screen (`POST /start`,
`/finish`, `/lap`, `/pause`, `/control/...`, `/workout`, `/ftp-test/...`, `/devices/off`, ...) reaches
the engine tab as a `command` event; with no engine tab the answer is 503.

The logger itself answers `GET /ride.fit`, `/log`, `/log/ride.csv?id=..`, `/log/garmin`, the coach (`/coach`, `/coach/plan`)
and music requests and `POST /quit`. Requests from other sites are refused (the Origin must match, and the Host must
be localhost or an IP address; other devices, which need the key, can also use a `.local` name), no site can
show the dashboard in a frame, and only a tab on this computer can be the engine tab. A request has 10 s to
arrive, and other devices can keep 30 connections open each, 100 in all.

## Testing

Nothing needs a trainer: the engine's tests use a fake Bluetooth stack, and the end-to-end tests
run the logger with `--demo`.

```bash
uv run pytest                 # logger: ride files, who runs the ride, restarts, settings, web server,
                              # origin protection, training log, coach

cd dashboard
pnpm install
pnpm test                     # Vitest: the engine (packets, trainer control, FTP test, .FIT), ride maths, components
pnpm build                    # the end-to-end tests use the built dashboard.html
pnpm exec playwright install chromium   # once
pnpm test:e2e                 # Playwright: a demo ride in Chromium at laptop and phone size
pnpm build:web && pnpm test:e2e:web   # the website build's demo ride (no logger)
pnpm test:all                 # typecheck + Vitest + Playwright
```

- `tests/` (pytest, run with uv): one file per area. `helpers/engine.py` stands in for the engine
  tab, `helpers/http.py` runs the logger's web server on a free port.
- `dashboard/test/unit/`: pure logic (`src/util/ride.ts`, `src/workout/workout.tsx`, the feed store).
- `dashboard/test/unit/engine-golden.test.ts`: the engine must give the same decoded packets, trainer
  commands and `.FIT` bytes as the Python logger it replaced (`test/fixtures/logger-*.json`).
- `dashboard/test/components/`: the dashboard and its panels in jsdom, against a fake event
  stream (`test/fixtures/`). Charts are stubbed there (uPlot needs a canvas) and covered end to end.
- `dashboard/test/e2e/`: starts `logger/thinkrider_logger.py --demo` on port 8765 (so a logger
  you have running on 8000 doesn't clash) and rides it: Start, Lap, Finish, the `.FIT` download,
  Resume, a workout, Trainer control, a reload mid-ride, a second screen and a logger that dies mid-ride. Output goes to `dashboard/test-results/`.
- `dashboard/test/e2e-web/`: serves `web-dist/index.html` on port 8766 and rides the website build's
  demo (`?demo`).
- `pnpm test:watch` reruns the Vitest tests on save.

Every pull request runs all of this on GitHub (`.github/workflows/checks.yml`). It also rebuilds
`dashboard/dashboard.html` and fails if the committed file is different: run `pnpm build` in
`dashboard/` and commit the result.

`node scripts/check-versions.mjs` checks that everything is on its latest version: Node on the newest
LTS line, Python on the newest release line (Python has no LTS), pnpm, the npm and Python packages, and the
GitHub Actions. It lists what is behind (major, minor or patch) and exits 1 if anything is. It needs
`pnpm install` in `dashboard/` first. GitHub runs it every Monday and on demand
(`.github/workflows/versions.yml`), never on pull requests.
