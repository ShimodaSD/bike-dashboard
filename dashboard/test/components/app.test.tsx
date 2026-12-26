// The whole dashboard against a fake logger stream: Start, Lap, Finish (two presses), keys,
// the ride strip and the finished screen. Charts are stubbed (uPlot needs a real canvas;
// the end-to-end tests cover them).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeEventSource, latestStream } from '../fixtures/eventsource';
import { ride } from '../fixtures/ride';
import { control, finished, recording, status } from '../fixtures/status';
import { gpx } from '../fixtures/gpx';
import { addRun } from '../../src/engine/climb-times';
import { climbId, routeSplits } from '../../src/route/race';
import { parseGpx } from '../../src/route/route';
import type { ClimbTimes, Status } from '../../src/types/feed';

vi.mock('../../src/charts/charts', () => ({ Charts: () => <div data-testid="charts" /> }));
// one famous climb on the Routes page (the real list is built from GPX files by scripts/route-presets.mjs)
vi.mock('../../src/route/presets.json', async () => {
  const { parseGpx } = await import('../../src/route/route');
  const { gpx } = await import('../fixtures/gpx');
  return { default: [{ id: 'test', from: 'the bottom', place: 'Testland', region: 'world',
                       route: parseGpx(gpx(4000, d => 100 + d * 0.07, { name: 'Famous test climb' })) }] };
});

const posted = () => vi.mocked(fetch).mock.calls.map(c => c[0]);

// Follow a link to a page: like a browser, jsdom moves the hash a moment after the click.
async function follow(user: ReturnType<typeof userEvent.setup>, link: HTMLElement) {
  const href = link.getAttribute('href'), hash = href === '#' ? '' : href;
  await user.click(link);
  while (window.location.hash !== hash) await new Promise(ok => setImmediate(ok));
  await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
}
// Press a tab in the page bar.
const openPage = (user: ReturnType<typeof userEvent.setup>, name: string) =>
  follow(user, within(screen.getByRole('navigation', { name: 'Pages' })).getByRole('link', { name: new RegExp(`^${name}`) }));

async function renderApp(st: Status = status(), history = ride([])) {
  vi.resetModules();                                // fresh feed and settings stores
  const { App } = await import('../../src/app');
  const user = userEvent.setup({ delay: null });
  render(<App />);
  latestStream().emit('init', { history, laps: [0], status: st });
  return user;
}

beforeEach(() => {
  FakeEventSource.all = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  localStorage.clear();
  localStorage.setItem('x2max.startCountdown', '0');   // Start posts at once; the countdown has its own tests
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date('2026-03-01T09:00:00Z'));
  window.location.hash = '';
});

describe('Start and Finish', () => {
  it('Start posts /start right away when nothing is unsaved', async () => {
    const user = await renderApp();
    expect(screen.getByRole('status', { name: '' })).toHaveTextContent('Nothing is saved until you press Start');
    await user.click(screen.getByRole('button', { name: /^Start/ }));
    expect(posted()).toContain('/start?ftp=200');
  });

  it('Start sends the weight from Settings, so it is saved with the ride', async () => {
    localStorage.setItem('x2max.kg', '72.5');
    const user = await renderApp();
    await user.click(screen.getByRole('button', { name: /^Start/ }));
    expect(posted()).toContain('/start?ftp=200&kg=72.5');
  });

  it('Finish needs a second press, not a double tap, within 4 s', async () => {
    const user = await renderApp(recording(), ride([200, 210, 220]));
    const finish = () => screen.getByRole('button', { name: /finish/i });
    await user.click(finish());
    expect(finish()).toHaveTextContent('Click again to finish');
    await user.click(finish());                       // double tap: ignored
    expect(posted()).not.toContain('/finish');
    act(() => vi.advanceTimersByTime(600));
    await user.click(finish());
    expect(posted()).toContain('/finish');
  });

  it('Finish disarms by itself after 4 s', async () => {
    const user = await renderApp(recording(), ride([200]));
    await user.click(screen.getByRole('button', { name: /finish/i }));
    act(() => vi.advanceTimersByTime(4100));
    expect(screen.getByRole('button', { name: /finish/i })).toHaveTextContent(/^Finish/);
  });

  it('keys: L lap, F twice to finish, S start', async () => {
    const user = await renderApp(recording(), ride([200]));
    await user.keyboard('l');
    expect(posted()).toContain('/lap');
    await user.keyboard('f');
    act(() => vi.advanceTimersByTime(600));
    await user.keyboard('f');
    expect(posted()).toContain('/finish');
    latestStream().emit('status', status());
    await user.keyboard('s');
    expect(posted()).toContain('/start?ftp=200');
  });

  it('F F finishes even when pressed quickly (the double-tap guard is for buttons)', async () => {
    const user = await renderApp(recording(), ride([200]));
    await user.keyboard('f');
    act(() => vi.advanceTimersByTime(100));
    await user.keyboard('f');
    expect(posted()).toContain('/finish');
  });

  it('holding F down does not finish (key repeats are one press)', async () => {
    const user = await renderApp(recording(), ride([200]));
    await user.keyboard('f');
    for (let i = 0; i < 4; i++) act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', repeat: true, bubbles: true })); });
    act(() => vi.advanceTimersByTime(1000));
    expect(posted()).not.toContain('/finish');
    expect(screen.getByRole('button', { name: /finish/i })).toHaveTextContent('again to finish');
  });

  it('S S starts a new ride over an unsaved one, pressed quickly', async () => {
    const user = await renderApp(finished(), ride([200, 200]));
    await user.keyboard('s');
    expect(posted().some(p => String(p).startsWith('/start'))).toBe(false);
    act(() => vi.advanceTimersByTime(100));
    await user.keyboard('s');
    expect(posted()).toContain('/start?ftp=200');
  });

  it('keys typed into a field are not shortcuts', async () => {
    const user = await renderApp();
    await openPage(user, 'Settings');
    await user.type(screen.getByLabelText('Weight'), 's');
    expect(posted().some(p => String(p).startsWith('/start'))).toBe(false);
  });
});

describe('countdown before Start', () => {
  const startBtn = () => within(screen.getByRole('banner')).getByRole('button', { name: /^(Start|Cancel start)/ });
  beforeEach(() => localStorage.setItem('x2max.startCountdown', '3'));

  it('counts 3, 2, 1 in a dialog, then posts /start', async () => {
    const user = await renderApp();
    await user.click(startBtn());
    const dialog = screen.getByRole('dialog', { name: 'Ride starts in' });
    expect(within(dialog).getByRole('timer')).toHaveTextContent('3');
    expect(startBtn()).toHaveTextContent('Cancel start');
    act(() => vi.advanceTimersByTime(1000));
    expect(within(dialog).getByRole('timer')).toHaveTextContent('2');
    act(() => vi.advanceTimersByTime(1000));
    expect(within(dialog).getByRole('timer')).toHaveTextContent('1');
    expect(posted().some(p => String(p).startsWith('/start'))).toBe(false);
    act(() => vi.advanceTimersByTime(1000));
    expect(posted()).toContain('/start?ftp=200');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('Cancel in the dialog stops it, nothing is posted', async () => {
    const user = await renderApp();
    await user.click(startBtn());
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /Cancel/ }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(5000));
    expect(posted().some(p => String(p).startsWith('/start'))).toBe(false);
    expect(startBtn()).toHaveTextContent(/^Start/);
  });

  it('S starts it and S again cancels', async () => {
    const user = await renderApp();
    await user.keyboard('s');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await user.keyboard('s');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(5000));
    expect(posted().some(p => String(p).startsWith('/start'))).toBe(false);
  });

  it('stops if the ride starts from another device', async () => {
    const user = await renderApp();
    await user.click(startBtn());
    act(() => latestStream().emit('status', recording()));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(5000));
    expect(posted().some(p => String(p).startsWith('/start'))).toBe(false);
  });

  it('Off in Settings starts at once', async () => {
    localStorage.setItem('x2max.startCountdown', '0');
    const user = await renderApp();
    await user.click(startBtn());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(posted()).toContain('/start?ftp=200');
  });
});

describe('recording', () => {
  it('shows REC, the ride time and the current lap', async () => {
    await renderApp(recording(), ride(Array(75).fill(250)));
    expect(screen.getAllByText('REC').length).toBeGreaterThan(0);
    expect(screen.getByText('Recording ride 1 · saved every second to')).toBeInTheDocument();
    const time = screen.getByText('Ride time').closest('.tile')!;
    expect(time).toHaveTextContent('1:15');
    expect(within(screen.getByLabelText('Current lap')).getByText('Lap 1')).toBeInTheDocument();
    expect(document.documentElement.dataset.ride).toBe('recording');
  });

  it('new samples update the numbers', async () => {
    await renderApp(recording(), ride([]));
    const h = ride(Array(31).fill(300));
    h.forEach(s => latestStream().emit('sample', s));
    expect(screen.getByText('Normalized power').closest('.tile')).toHaveTextContent('300W');
  });

  it('a lap flashes "Lap 2 started"', async () => {
    await renderApp(recording(), ride(Array(10).fill(200)));
    latestStream().emit('laps', [0, 10]);
    expect(document.querySelector('.strip')).toHaveTextContent('Lap 2 started');          // read out
    expect(document.querySelector('.lapnow')).toHaveTextContent('Lap 2 started');      // and seen in Ride time
  });

  it('Start on another page goes back to the live numbers', async () => {
    const user = await renderApp();
    await openPage(user, 'Settings');
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Start/ }));
    await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
    expect(window.location.hash).toBe('');
    expect(screen.getByTestId('charts')).toBeInTheDocument();
    expect(posted()).toContain('/start?ftp=200');
  });

  it('with no trainer, Start is Connect trainer and opens Devices (button and S key)', async () => {
    const user = await renderApp(status({ state: 'off', connected: false, device: null }));
    expect(screen.queryByRole('button', { name: /^Start(?! FTP)/ })).not.toBeInTheDocument();
    expect(screen.getByRole('status', { name: '' })).toHaveTextContent('No trainerConnect a trainer to start the ride.');
    expect(screen.getByText('Connect a trainer to record')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Connect trainer/ }));
    await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
    expect(window.location.hash).toBe('#devices');
    expect(posted().some(p => String(p).startsWith('/start'))).toBe(false);
    window.location.hash = '';
    await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
    await user.keyboard('s');
    expect(window.location.hash).toBe('#devices');
    expect(posted().some(p => String(p).startsWith('/start'))).toBe(false);
  });

  it('Connect trainer turns back into Start once the trainer connects', async () => {
    await renderApp(status({ state: 'searching', connected: false }));
    expect(screen.getByRole('button', { name: /^Connect trainer/ })).toBeInTheDocument();
    act(() => { latestStream().emit('status', status()); });
    expect(screen.queryByRole('button', { name: /^Connect trainer/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Start(?! FTP)/ })).toBeInTheDocument();
    expect(screen.getByRole('status', { name: '' })).toHaveTextContent('Nothing is saved until you press Start');
  });

  it('a ride keeps recording on other pages: Live shows the time, the ride keys still work', async () => {
    const user = await renderApp(recording(), ride(Array(75).fill(250)));
    await openPage(user, 'Past rides');
    expect(screen.queryByTestId('charts')).not.toBeInTheDocument();
    const live = within(screen.getByRole('navigation', { name: 'Pages' })).getByRole('link', { name: /^Live/ });
    expect(live).toHaveTextContent('1:15');
    expect(live).toHaveAccessibleName(/recording/);
    await user.keyboard('l');
    expect(posted()).toContain('/lap');
    expect(screen.getByRole('button', { name: /^Finish/ })).toBeInTheDocument();
  });
});

describe('pause', () => {
  const paused = () => recording({ ride: { state: 'recording', n: 1, fit: null, dir: 'x2max_20260301_090000', paused: true } });

  it('Pause posts /pause?on=1, Resume /pause?on=0, P toggles', async () => {
    const user = await renderApp(recording(), ride(Array(30).fill(200)));
    await user.click(screen.getByRole('button', { name: /^Pause/ }));
    expect(posted()).toContain('/pause?on=1');
    latestStream().emit('status', paused());
    expect(screen.getByRole('button', { name: /^Resume/ })).toHaveAttribute('aria-pressed', 'true');
    await user.keyboard('p');
    expect(posted()).toContain('/pause?on=0');
  });

  it('Resume counts down first, then posts /pause?on=0', async () => {
    localStorage.setItem('x2max.startCountdown', '3');
    const user = await renderApp(paused(), ride(Array(30).fill(200)));
    await user.click(screen.getByRole('button', { name: /^Resume/ }));
    const dialog = screen.getByRole('dialog', { name: 'Ride resumes in' });
    expect(within(dialog).getByRole('timer')).toHaveTextContent('3');
    expect(within(screen.getByRole('banner')).getByRole('button', { name: /^Cancel resume/ })).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(2000));
    expect(posted()).not.toContain('/pause?on=0');
    act(() => vi.advanceTimersByTime(1000));
    expect(posted()).toContain('/pause?on=0');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('P again while counting cancels the resume, Pause has no countdown', async () => {
    localStorage.setItem('x2max.startCountdown', '3');
    const user = await renderApp(paused(), ride(Array(30).fill(200)));
    await user.keyboard('p');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await user.keyboard('p');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(5000));
    expect(posted()).not.toContain('/pause?on=0');
    latestStream().emit('status', recording());
    await user.keyboard('p');
    expect(posted()).toContain('/pause?on=1');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('stops if the ride is resumed from another device', async () => {
    localStorage.setItem('x2max.startCountdown', '3');
    const user = await renderApp(paused(), ride(Array(30).fill(200)));
    await user.keyboard('p');
    act(() => latestStream().emit('status', recording()));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(5000));
    expect(posted()).not.toContain('/pause?on=0');
  });

  it('while paused the strip and the ride time say so and the numbers are live', async () => {
    await renderApp(paused(), ride(Array(75).fill(250)));
    expect(screen.getByText(/Ride 1 paused/)).toBeInTheDocument();
    const time = screen.getByText('Ride time').closest('.tile')!;
    expect(time).toHaveTextContent('Paused');
    expect(time).toHaveTextContent('1:15');
    expect(time).toHaveTextContent('Timer stopped');
    latestStream().emit('preview', { power_w: 0, cadence_rpm: 0, speed_kmh: 0, heart_rate_bpm: 120 });
    expect(screen.getByText('Heart rate').closest('.tile')).toHaveTextContent('120bpm');
  });
});

describe('workout targets on the tiles', () => {
  const sweetSpot = (over = {}) => localStorage.setItem('x2max.workout', JSON.stringify({ name: 'Sweet spot', total: 600,
    segs: [{ dur: 600, lo: 0.9, hi: 0.9, unit: 'ftp', cad: 90, hr: 150, name: 'Steady', ...over }] }));

  it('shows the target now next to the live number, coloured when off', async () => {
    sweetSpot();
    await renderApp(recording(), ride(Array(40).fill(150), { cadence_rpm: 91, heart_rate_bpm: 150 }));
    const power = screen.getByText('Power · 3 s').closest('.tile')!;          // one number for power and target
    expect(power.querySelector('.tgt')).toHaveTextContent('Target 180 W');
    expect(power.querySelector('.tgt')).toHaveClass('low');                  // 150 W vs 180 W
    expect(power.querySelector('.delta')).toHaveTextContent('−30 W push harder');   // big, under the number
    expect(power).toHaveClass('off');                                        // amber frame
    expect(screen.getByText('Cadence').closest('.tile')).not.toHaveClass('off');
    expect(screen.getByText('Cadence').closest('.tile')!.querySelector('.tgt')).toHaveClass('ok');
    expect(screen.getByText('Heart rate').closest('.tile')!.querySelector('.tgt')).toHaveTextContent('150 bpm');
    expect(screen.getByText('Speed').closest('.tile')!.querySelector('.tgt')).toBeNull();   // no speed target
  });

  it('the workout comes from the logger, so a phone follows the laptop', async () => {
    const wo = { name: 'From the laptop', total: 600, segs: [{ dur: 600, lo: 0.9, hi: 0.9, unit: 'ftp' as const, cad: null, name: 'Steady' }] };
    await renderApp(recording({ workout: wo }), ride(Array(40).fill(180)));
    expect(screen.getByRole('region', { name: 'Workout' })).toHaveTextContent('From the laptop');
    expect(document.querySelector('.hero .power .delta')).toHaveTextContent('On target');
  });

  it('loading or removing a workout goes to the logger', async () => {
    const wo = { name: 'Sweet spot', total: 600, segs: [{ dur: 600, lo: 0.9, hi: 0.9, unit: 'ftp' as const, cad: null, name: 'Steady' }] };
    const user = await renderApp(status({ workout: wo }), ride([]));
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    const call = vi.mocked(fetch).mock.calls.find(c => c[0] === '/workout');
    expect(call?.[1]).toMatchObject({ method: 'POST', body: '' });
  });

  it('no targets without a workout or before Start', async () => {
    await renderApp(recording(), ride(Array(40).fill(150)));
    expect(document.querySelector('.hero .tgt')).toBeNull();
    sweetSpot();
    await renderApp(status(), ride([]));
    expect(document.querySelector('.hero .tgt')).toBeNull();
  });
});

describe('finished', () => {
  it('shows the saved file, Resume and the Send buttons', async () => {
    const user = await renderApp(finished(), ride(Array(90).fill(200)));
    expect(screen.getByText('ride_20260301_090000.fit in x2max_20260301_090000/')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Resume ride' }));
    expect(posted()).toContain('/resume');
    const strava = screen.getByRole('link', { name: 'Send to Strava' });
    expect(strava).toHaveAttribute('href', '/ride.fit');
  });

  it('Resume ride counts down first, then posts /resume', async () => {
    localStorage.setItem('x2max.startCountdown', '3');
    const user = await renderApp(finished(), ride([200, 200]));
    await user.click(screen.getByRole('button', { name: 'Resume ride' }));
    expect(screen.getByRole('dialog', { name: 'Ride resumes in' })).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(2000));
    expect(posted()).not.toContain('/resume');
    act(() => vi.advanceTimersByTime(1000));
    expect(posted()).toContain('/resume');
  });

  it('Clear on Live needs a second press', async () => {
    const user = await renderApp(finished(), ride(Array(90).fill(200)));
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(posted()).not.toContain('/clear');
    act(() => vi.advanceTimersByTime(600));
    await user.click(screen.getByRole('button', { name: 'Click again to clear' }));
    expect(posted()).toContain('/clear');
  });

  it('no Clear on Live while recording', async () => {
    await renderApp(recording(), ride(Array(40).fill(150)));
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
  });

  it('Send to Strava opens the upload page and marks the download done', async () => {
    const open = vi.fn();
    vi.stubGlobal('open', open);
    const user = await renderApp(finished(), ride(Array(90).fill(200)));
    await user.click(screen.getByRole('link', { name: 'Send to Strava' }));
    expect(open).toHaveBeenCalledWith('https://www.strava.com/upload/select', '_blank', 'noopener');
    expect(screen.getByRole('link', { name: 'Send to Strava (done)' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Download .FIT (done)' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Start new ride/ }));
    expect(posted()).toContain('/start?ftp=200');            // downloaded: no second press needed
  });

  it('Start over a ride that was never downloaded asks twice', async () => {
    const user = await renderApp(finished(), ride(Array(90).fill(200)));
    await user.click(screen.getByRole('button', { name: /Start new ride/ }));
    expect(posted().some(p => String(p).startsWith('/start'))).toBe(false);
    expect(screen.getByText(/Starting again clears these buttons/)).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(600));
    await user.click(screen.getByRole('button', { name: /again to start/ }));
    expect(posted()).toContain('/start?ftp=200');
  });

  it('nothing recorded', async () => {
    await renderApp(finished(null), ride([]));
    expect(screen.getByText('Ride finished. Nothing was recorded.')).toBeInTheDocument();
  });

  it('shows the ride summary', async () => {
    await renderApp(finished(), ride(Array(120).fill(180)));
    expect(screen.getByText('Avg power · ride')).toBeInTheDocument();
    expect(screen.getByText('Calories').closest('.tile')).toHaveTextContent('27kcal22 kJ of work');
    expect(screen.getByText('Best 1 min').closest('.tile')).toHaveTextContent('180W');
  });
});

describe('ride review', () => {
  it('evaluates the finished ride', async () => {
    await renderApp(finished(), ride(Array(3600).fill(150)));
    const review = screen.getByRole('region', { name: 'Ride review' });
    expect(within(review).getByText('Tempo ride')).toBeInTheDocument();
    expect(review).toHaveTextContent('Moderate load');
    expect(review).toHaveTextContent('Heart rate held');
  });

  it("rates the ride's peaks in W/kg with the weight saved with the ride", async () => {
    localStorage.setItem('x2max.kg', '90');                         // changed since: the ride keeps 75 kg
    const st = finished();
    await renderApp({ ...st, ride: { ...st.ride, kg: 75 } }, ride(Array(1500).fill(300)));
    const review = screen.getByRole('region', { name: 'Ride review' });
    expect(review).toHaveTextContent('Power profile at 75 kg, saved with this ride');
    const peak = (label: string) => within(review).getByText(label).closest('div')!;
    expect(peak('Best 5 min')).toHaveTextContent('4.00 W/kg300 W · Cat 4');      // men's 5 min: Moderate ≥ 3.46
    expect(peak('Best 20 min')).toHaveTextContent('4.00 W/kg300 W · Cat 3');     // as FTP: 3.80 W/kg, Good ≥ 3.38
    expect(peak('Normalized')).toHaveTextContent('4.00 W/kgavg 4.00 · 6.0 kJ/kg');
  });

  it('without a weight the peaks are in watts, with a pointer to Settings', async () => {
    await renderApp(finished(), ride(Array(600).fill(200)));
    const review = screen.getByRole('region', { name: 'Ride review' });
    expect(within(review).getByText('Best 5 min').closest('div')).toHaveTextContent('200 W');
    expect(review).toHaveTextContent('Set your weight in Settings to see W/kg');
  });

  it('reviews a ride file without touching the live ride', async () => {
    window.location.hash = '#rides';
    const user = await renderApp();
    const page = screen.getByRole('region', { name: 'Past rides' });
    await user.click(within(page).getByText('Or review a ride file from this computer'));
    const fit = readFileSync(join(import.meta.dirname, '../fixtures/ride.fit'));
    await user.upload(within(page).getByLabelText('Choose a ride file'), new File([fit], 'ride.fit'));
    const review = await within(page).findByRole('region', { name: 'Ride review' }, { timeout: 3000 });
    expect(review).toHaveTextContent('Sweet spot ride');            // FTP 200: 15 min at 150 W, 15 at 200 W
    expect(review).toHaveTextContent('Heart-rate drift not judged');  // power stepped up halfway
    expect(page).toHaveTextContent('29:30');
    expect(posted().filter(p => p !== '/log')).toEqual([]);          // nothing sent to the logger (the page reads the log)
  });

  it('says when a file cannot be read', async () => {
    window.location.hash = '#rides';
    const user = await renderApp();
    const page = screen.getByRole('region', { name: 'Past rides' });
    await user.upload(within(page).getByLabelText('Choose a ride file'), new File(['nope'], 'ride.fit'));
    expect(await within(page).findByText('This .fit file is empty or cut short.', {}, { timeout: 3000 })).toHaveAttribute('role', 'alert');
  });

  it('is only on the finished screen', async () => {
    await renderApp(recording(), ride(Array(600).fill(150)));
    expect(screen.queryByRole('region', { name: 'Ride review' })).not.toBeInTheDocument();
  });
});

describe('Ask Claude', () => {
  const coachOn = { ...finished(), coach: { claude: true, garmin: true, model: 'claude-opus-5-5' } };
  const result = {
    review: { headline: 'Solid tempo hour.', verdict: 'good', went_well: ['Even pacing'], to_improve: ['Start easier'],
              load: 'Three rides this week, moderate load.', next_session: '60 min Z2 at 140-160 W.' },
    recent: [{ date: '2026-11-17 18:00:00', name: 'Zwift', type: 'virtual_ride', cycling: true, duration_min: 60, tss: 55, np_w: 170 }],
    garmin_note: null, model: 'claude-opus-5-5',
  };
  // /coach answers `coachRes`; /log has one ride, /log/garmin none
  const logRide = { id: 'x2max_a/session_1hz.csv', start: '2026-02-27T18:00:00Z', secs: 3600, moving: 3600, km: 30, kj: 700,
    avg_w: 190, np_w: 200, max_w: 400, avg_hr: 140, max_hr: 170, best: {}, ftp_w: 200, kg: null };
  const answerCoach = (coachRes: () => Response) => vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
    const path = String(input).split('?')[0];
    if (path === '/coach') return coachRes();
    if (path === '/log') return new Response(JSON.stringify({ rides: [logRide], ftp_tests: [] }));
    if (path === '/log/garmin') return new Response(JSON.stringify({ rides: [] }));
    return new Response('ok');
  });

  it('sends the ride summary and shows the coach\'s review', async () => {
    const user = await renderApp(coachOn, ride(Array(3600).fill(150)));
    answerCoach(() => new Response(JSON.stringify(result), { status: 200 }));
    expect(screen.getByText(/Sends this ride's summary, your training log and your recent Garmin activities, sleep and HRV to Anthropic/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Ask Claude/ }));
    const card = await screen.findByRole('region', { name: "Claude's review" });
    expect(card).toHaveTextContent('Solid tempo hour.');
    expect(card).toHaveTextContent('60 min Z2 at 140-160 W.');
    expect(card).toHaveTextContent('your last 1 Garmin activity');
    const [url, init] = vi.mocked(fetch).mock.calls.at(-1)!;
    expect(url).toBe('/coach');
    expect(posted()).toEqual(expect.arrayContaining(['/log', '/log/garmin']));
    const sent = JSON.parse(String(init!.body));
    expect(sent.training_log.today.fitness).toBeGreaterThan(0);
    expect(sent.training_log.rides[0]).toMatchObject({ name: 'Indoor ride', minutes: 60, tss: 100, how: 'saved' });
    expect(sent.ride).toMatchObject({ duration_min: 60, np_w: 150, ftp_w: 200, tss: 56 });
    expect(sent.ride.profile_1min).toHaveLength(60);
    expect(sent.local_review.kind).toBe('Tempo ride');
  });

  it('shows the logger\'s error and lets you try again', async () => {
    const user = await renderApp(coachOn, ride(Array(600).fill(150)));
    answerCoach(() => new Response(JSON.stringify({ error: 'Anthropic refused the API key.' }), { status: 503 }));
    await user.click(screen.getByRole('button', { name: /Ask Claude/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Anthropic refused the API key.');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
  });

  it('asks without the log when the log can\'t be read', async () => {
    const user = await renderApp(coachOn, ride(Array(600).fill(150)));
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) =>
      String(input) === '/coach' ? new Response(JSON.stringify(result)) : new Response('nope', { status: 500 }));
    await user.click(screen.getByRole('button', { name: /Ask Claude/ }));
    await screen.findByRole('region', { name: "Claude's review" });
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls.at(-1)![1]!.body))).not.toHaveProperty('training_log');
  });

  it('without an API key it says how to set it up and sends nothing', async () => {
    await renderApp({ ...finished(), coach: { claude: false, garmin: false, model: 'claude-opus-5-5' } }, ride(Array(600).fill(150)));
    expect(screen.getByText(/Add/).closest('p')).toHaveTextContent('Add ANTHROPIC_API_KEY to the .env file');
    expect(screen.queryByRole('button', { name: /Ask Claude/ })).not.toBeInTheDocument();
  });
});

describe('Stats page', () => {
  const WO = { name: 'Sweet spot', total: 600, segs: [
    { dur: 300, lo: 0.5, hi: 0.5, unit: 'ftp', cad: null, name: 'Warm-up' },
    { dur: 300, lo: 0.9, hi: 0.9, unit: 'ftp', cad: null, name: 'Steady' }] };

  it('compares this ride with its workout, step by step', async () => {
    window.location.hash = '#stats';
    localStorage.setItem('x2max.ftp', '200');
    await renderApp({ ...finished(), workout: WO } as Status, ride([...Array(300).fill(100), ...Array(300).fill(180)]));
    const page = screen.getByRole('region', { name: 'Stats' });
    expect(within(page).getByRole('combobox', { name: 'Ride' })).toHaveDisplayValue(/This ride · Sweet spot/);
    expect(within(page).getByRole('region', { name: /Precision/ })).toHaveTextContent('100%Spot on');
    const steps = within(page).getByRole('region', { name: 'Step by step' });
    expect(within(steps).getAllByRole('row')).toHaveLength(3);
    expect(within(steps).getAllByText('180 W', { selector: 'td' })).toHaveLength(2);           // target and average
    expect(within(page).getByRole('region', { name: /All stats/ })).toHaveTextContent('Normalized power');
  });

  it('keeps judging a finished ride against the workout it followed', async () => {
    window.location.hash = '#stats';
    const st = { ...finished(), workout: { ...WO, name: 'Tomorrow' } } as Status;
    localStorage.setItem('x2max.rideWorkout', JSON.stringify({ ride: `${st.ride.dir}:${st.ride.n}`, wo: WO }));
    await renderApp(st, ride(Array(600).fill(150)));
    expect(screen.getByRole('combobox', { name: 'Ride' })).toHaveDisplayValue(/This ride · Sweet spot/);
    expect(screen.getByRole('button', { name: 'Compare with Tomorrow' })).toBeInTheDocument();
  });

  it('remembers the workout loaded while the ride recorded', async () => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});          // jsdom has none; the page goes to the top on Finish
    window.location.hash = '#stats';
    const rec = recording(), done = { ...finished(), ride: { ...rec.ride, state: 'finished' } };
    await renderApp({ ...rec, workout: { ...WO, name: 'First' } } as Status, ride(Array(600).fill(150)));
    latestStream().emit('status', { ...rec, workout: WO });                              // swapped mid-ride
    latestStream().emit('status', { ...done, workout: WO });
    latestStream().emit('status', { ...done, workout: { ...WO, name: 'Tomorrow' } });    // for the next ride
    expect(screen.getByRole('combobox', { name: 'Ride' })).toHaveDisplayValue(/This ride · Sweet spot/);
  });

  it('a workout kept from another ride doesn’t stick to this one', async () => {
    window.location.hash = '#stats';
    localStorage.setItem('x2max.rideWorkout', JSON.stringify({ ride: 'old:1', wo: { ...WO, name: 'Last week' } }));
    await renderApp({ ...finished(), workout: WO } as Status, ride(Array(600).fill(150)));
    expect(screen.getByRole('combobox', { name: 'Ride' })).toHaveDisplayValue(/This ride · Sweet spot/);
  });

  it('opens a saved ride with the workout saved with it', async () => {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const path = String(input).split('?')[0];
      const start = new Date(Date.UTC(2026, 10, 1, 18));
      if (path === '/log') return new Response(JSON.stringify({ rides: [{ id: 'x2max_a/session_1hz.csv', start: start.toISOString(), secs: 600,
        moving: 600, km: 5, kj: 100, avg_w: 150, np_w: 150, max_w: 200, avg_hr: null, max_hr: null, best: {}, ftp_w: 200, kg: null, workout: 'Sweet spot' }] }));
      if (path === '/log/ride.csv') return new Response(['t,timestamp_utc,lap,power_w,cadence_rpm,speed_kmh,heart_rate_bpm,distance_m,energy_kj,grade_pct,weight_kg,ftp_w']
        .concat(Array.from({ length: 600 }, (_, i) => `${i},${new Date(+start + i * 1000).toISOString()},1,${i < 300 ? 100 : 160},90,30,,${i * 8},0,,,200`)).join('\n'));
      if (path === '/log/workout.json') return new Response(JSON.stringify(WO));
      return new Response('ok');
    });
    window.location.hash = '#stats';
    await renderApp();
    const prec = await screen.findByRole('region', { name: /Precision · Sweet spot/ }, { timeout: 3000 });
    expect(posted()).toContain('/log/workout.json?id=x2max_a%2Fsession_1hz.csv');
    expect(prec).toHaveTextContent('Off plan');                // 160 W for 180 W in the second half
    expect(prec).toHaveTextContent('easier than planned');
  });
});

describe('Past rides page', () => {
  const garminOn = { ...status(), coach: { claude: true, garmin: true, model: 'claude-opus-5-5' } };
  const rides = [
    { id: 111, date: '2026-11-18 18:30:00', name: 'Sweet spot', type: 'virtual_ride', cycling: true, duration_min: 30, distance_km: 15.2, np_w: 180, tss: 40, avg_hr: 140 },
    { id: 222, date: '2026-11-16 07:00:00', name: 'Long ride', type: 'road_biking', cycling: true, duration_min: 120, distance_km: 60, np_w: 160, tss: 110, avg_hr: 130 },
  ];

  it('is linked from the ready screen and swaps the live dashboard out', async () => {
    await renderApp();
    expect(screen.getByRole('link', { name: 'Past rides' })).toHaveAttribute('href', '#rides');
    expect(screen.getByRole('link', { name: 'Live' })).toHaveAttribute('aria-current', 'page');
    act(() => { window.location.hash = '#rides'; window.dispatchEvent(new HashChangeEvent('hashchange')); });
    expect(screen.getByRole('heading', { name: 'Past rides' })).toBeInTheDocument();
    expect(screen.queryByTestId('charts')).not.toBeInTheDocument();
    await act(async () => { window.location.hash = ''; window.dispatchEvent(new HashChangeEvent('hashchange')); });
    expect(screen.getByTestId('charts')).toBeInTheDocument();
  });

  // The logger's answers for the Past rides page, by URL (anything else: the default 'ok').
  // dated from the tests' clock (vi.setSystemTime), read when a test runs
  const ago = (d: number, h = 18) => { const t = new Date(); t.setDate(t.getDate() - d); t.setHours(h, 0, 0, 0); return t; };
  const csv = (n: number, w: number, start: Date) => ['t,timestamp_utc,lap,power_w,cadence_rpm,speed_kmh,heart_rate_bpm,distance_m,energy_kj,grade_pct,weight_kg,ftp_w']
    .concat(Array.from({ length: n }, (_, i) => `${i},${new Date(+start + i * 1000).toISOString()},1,${w},90,30,140,${i * 8},0,,,250`)).join('\n');
  const logRides = () => [
    { id: 'x2max_a/session_1hz.csv', start: ago(2).toISOString(), secs: 3600, moving: 3600, km: 30, kj: 720, avg_w: 200, np_w: 250,
      max_w: 400, avg_hr: 140, max_hr: 170, best: { 5: 500, 60: 350, 300: 300, 1200: 290 }, ftp_w: 250, kg: 72 },
  ];
  const garminLog = () => [
    { id: 222, date: `${ago(1).toLocaleDateString('sv')} 08:00:00`, name: 'Long ride', type: 'road_biking', duration_min: 120,
      distance_km: 60, avg_power_w: null, np_w: null, avg_hr: 130, tss: 110 },
  ];
  function answer(over: Record<string, Response | (() => Response)> = {}) {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input), path = url.split('?')[0];
      const o = over[path];
      if (o) return typeof o === 'function' ? o() : o.clone();
      if (path === '/log') return new Response(JSON.stringify({ rides: logRides() }));
      if (path === '/log/garmin') return new Response(JSON.stringify({ rides: garminLog() }));
      if (path === '/log/ride.csv') return new Response(csv(1300, 260, ago(2)));
      if (path === '/garmin/activity.fit') return new Response(readFileSync(join(import.meta.dirname, '../fixtures/ride.fit')));
      return new Response('ok');
    });
  }

  it('without a Garmin key it counts the rides here and says how to add Garmin', async () => {
    answer();
    window.location.hash = '#rides';
    await renderApp({ ...status(), coach: { claude: true, garmin: false, model: 'claude-opus-5-5' } });
    const page = screen.getByRole('region', { name: 'Past rides' });
    expect(await within(page).findByRole('region', { name: 'Training log' })).toBeInTheDocument();
    expect(page).toHaveTextContent('Add GARMIN_API_KEY to the .env file');
    expect(posted()).toContain('/log');
    expect(posted()).not.toContain('/log/garmin');
    expect(screen.getAllByRole('button', { name: /Indoor ride/ })).toHaveLength(1);
  });

  it('shows fitness, fatigue and form from the rides here and on Garmin', async () => {
    answer();
    window.location.hash = '#rides';
    await renderApp(garminOn);
    const log = await screen.findByRole('region', { name: 'Training log' });
    await screen.findByRole('button', { name: /Long ride/ });
    expect(posted()).toContain('/log/garmin');
    const nums = within(log).getAllByRole('definition').map(d => d.textContent);
    expect(Number(nums[0])).toBeGreaterThan(0);                           // fitness
    expect(screen.getByRole('button', { name: /Long ride/ })).toHaveTextContent('Load 110');
    expect(screen.getByRole('button', { name: /Indoor ride/ })).toHaveTextContent('Load 100');   // 1 h at NP = FTP
    expect(within(log).getByText('290')).toBeInTheDocument();               // best 20 min
  });

  it('suggests the FTP the best 20 minutes gives, and Use sets it', async () => {
    answer();
    window.location.hash = '#rides';
    const user = await renderApp(garminOn);
    await user.click(await screen.findByRole('button', { name: 'Use 275 W' }));   // 290 × 0.95, FTP set: 200
    expect(JSON.parse(localStorage.getItem('x2max.ftp')!)).toBe(275);
  });

  it('opens a ride recorded here with its review', async () => {
    answer();
    window.location.hash = '#rides';
    const user = await renderApp(garminOn);
    await user.click(await screen.findByRole('button', { name: /Indoor ride/ }));
    expect(posted()).toContain('/log/ride.csv?id=x2max_a%2Fsession_1hz.csv');
    expect(await screen.findByRole('region', { name: 'Ride review' }, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Indoor ride/ })).toHaveAttribute('aria-pressed', 'true');
  });

  it('opens a Garmin ride from Garmin', async () => {
    answer();
    window.location.hash = '#rides';
    const user = await renderApp(garminOn);
    await user.click(await screen.findByRole('button', { name: /Long ride/ }));
    expect(posted()).toContain('/garmin/activity.fit?id=222');
    expect(await screen.findByRole('region', { name: 'Ride review' }, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Ask Claude/ })).toBeInTheDocument();
  });

  it('says when Garmin can’t be read, and still counts the rides here', async () => {
    answer({ '/log/garmin': () => new Response(JSON.stringify({ error: 'Garmin refused the API key: it may have expired.' }), { status: 503 }) });
    window.location.hash = '#rides';
    await renderApp(garminOn);
    const log = await screen.findByRole('region', { name: 'Training log' });
    expect(await within(log).findByText(/Garmin rides aren.t counted: Garmin refused the API key/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Indoor ride/ })).toBeInTheDocument();
  });

  it('older rides take the FTP picked for them', async () => {
    answer({ '/log': () => new Response(JSON.stringify({ rides: [{ ...logRides()[0], ftp_w: null }] })) });
    window.location.hash = '#rides';
    const user = await renderApp(garminOn);
    const ride = await screen.findByRole('button', { name: /Indoor ride/ });
    expect(ride).toHaveTextContent(/Load 156 est\./);                       // today's FTP, 200 W: (250/200)² × 100
    await user.selectOptions(screen.getByLabelText('FTP for older rides'), 'fixed');
    await user.clear(screen.getByLabelText('FTP for older rides, watts'));
    await user.type(screen.getByLabelText('FTP for older rides, watts'), '250{Enter}');
    expect(screen.getByRole('button', { name: /Indoor ride/ })).toHaveTextContent('Load 100');
  });
});

describe('connection', () => {
  it('says when the logger is gone', async () => {
    await renderApp();
    act(() => latestStream().onerror!());
    expect(screen.getByRole('alert')).toHaveTextContent('lost contact with the logger');
  });

  it('opens Devices on first start (no trainer remembered)', async () => {
    await renderApp(status({ devices: { trainer: { mode: 'auto' }, hr: { mode: 'auto' } } }));
    expect(screen.getByRole('heading', { name: 'Devices' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Devices' })).toHaveAttribute('aria-current', 'page');
  });

  it('a ride whose tab was reloaded says it waits for the trainer', async () => {
    await renderApp(recording({ state: 'off', connected: false, device: null }), ride([200, 200]));
    expect(document.querySelector('.strip')).toHaveTextContent('No trainer: the ride timer waits and goes on by itself');
    latestStream().emit('status', recording());
    expect(document.querySelector('.strip')).toHaveTextContent('Recording ride 1');
  });

  it('a finished ride says Saved only once its file is on disk', async () => {
    const st = finished();
    await renderApp({ ...st, ride: { ...st.ride, saved: false } }, ride([200, 200]));
    expect(document.querySelector('.strip')).toHaveTextContent('Saving…');
    latestStream().emit('status', { ...st, ride: { ...st.ride, saved: true } });
    expect(document.querySelector('.strip')).toHaveTextContent('Saved on this computer');
  });

  it('the logo goes back to Live', async () => {
    const user = await renderApp();
    await openPage(user, 'Settings');
    await follow(user, screen.getByRole('link', { name: /go to Live/ }));
    expect(screen.getByTestId('charts')).toBeInTheDocument();
  });

  it('first-start Devices gives way when Live is pressed', async () => {
    const user = await renderApp(status({ devices: { trainer: { mode: 'auto' }, hr: { mode: 'auto' } } }));
    await openPage(user, 'Live');
    expect(screen.queryByRole('heading', { name: 'Devices' })).not.toBeInTheDocument();
    expect(screen.getByTestId('charts')).toBeInTheDocument();
  });

  it('header pills show trainer and heart-rate state', async () => {
    await renderApp(status({ state: 'reconnecting', hr: { state: 'searching', device: null } }));
    const pills = screen.getByRole('link', { name: /Open Devices/ });
    expect(pills).toHaveAttribute('href', '#devices');
    expect(pills).toHaveTextContent('Trainer lost · reconnecting (timer paused)');
    expect(pills).toHaveTextContent('HR · looking for watch or strap');
  });
});

describe('Routes page', () => {
  const CLIMB = gpx(3000, d => 20 + d * 0.06, { name: 'Sa Calobra test' });   // a steady 6 % climb
  const keep = () => localStorage.setItem('x2max.route', JSON.stringify(parseGpx(CLIMB)));
  const grades = () => posted().filter(p => String(p).startsWith('/control/grade'));

  it('imports a GPX route: its numbers, profile and kilometres', async () => {
    window.location.hash = '#route';
    const user = await renderApp();
    const page = screen.getByRole('region', { name: 'Routes' });
    await user.upload(within(page).getByLabelText('Import GPX route'), new File([CLIMB], 'climb.gpx', { type: 'application/gpx+xml' }));
    const route = await within(page).findByRole('region', { name: 'Sa Calobra test' });
    expect(route).toHaveTextContent('Distance3.00 km');
    expect(route).toHaveTextContent('Climbing180 m');
    expect(within(route).getByRole('img', { name: /Elevation profile of Sa Calobra test: 3.00 km, 180 m of climbing/ })).toBeInTheDocument();
    expect(route).toHaveTextContent('Starts when you press Start');
    expect(within(page).getAllByRole('row')).toHaveLength(4);                 // header + 3 km
    expect(JSON.parse(localStorage.getItem('x2max.route')!).name).toBe('Sa Calobra test');
    await user.click(within(page).getByRole('button', { name: 'Remove route' }));
    expect(within(page).queryByRole('region', { name: 'Sa Calobra test' })).not.toBeInTheDocument();
  });

  it('a famous climb loads with one press', async () => {
    window.location.hash = '#route';
    const user = await renderApp();
    const famous = screen.getByRole('region', { name: 'Famous climbs' });
    expect(within(famous).getByRole('heading', { name: 'Around the world' })).toBeInTheDocument();
    expect(within(famous).queryByRole('heading', { name: 'Brazil' })).not.toBeInTheDocument();     // none there
    const climb = within(famous).getByRole('button', { name: /Famous test climb/ });
    expect(climb).toHaveTextContent('from the bottom · Testland4.00 km · 280 m up · 7.0 % average');
    await user.click(climb);
    expect(climb).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('region', { name: 'Famous test climb' })).toHaveTextContent('Climbing280 m');
  });

  it('says why a file cannot be used', async () => {
    window.location.hash = '#route';
    const user = await renderApp();
    await user.upload(screen.getByLabelText('Import GPX route'), new File([gpx(2000, null)], 'flat.gpx'));
    expect(await screen.findByRole('alert')).toHaveTextContent('no elevation');
  });

  it('with Trainer control off, offers to turn it on', async () => {
    window.location.hash = '#route';
    keep();
    const user = await renderApp();
    await user.click(screen.getByRole('button', { name: 'Turn on Trainer control' }));
    expect(posted()).toContain('/control?on=1');
  });

  it('while recording in Climb the trainer gets the road’s grade, and Live shows where you are', async () => {
    keep();
    await renderApp(recording({ control: control({ enabled: true, state: 'on', mode: 'sim' }) }), ride(Array(120).fill(250)));
    expect(grades()).toEqual(['/control/grade?pct=6']);
    const band = screen.getByRole('region', { name: 'Route' });
    expect(band).toHaveTextContent('Sa Calobra test');
    expect(band).toHaveTextContent('6.0 %');
    expect(band).toHaveTextContent(/still to climb/);
    expect(screen.getByRole('region', { name: 'Trainer control' })).toHaveTextContent('The route sets the grade as you ride.');
  });

  it('ERG keeps its power: the route only moves along', async () => {
    keep();
    await renderApp(recording({ control: control({ enabled: true, state: 'on', mode: 'erg' }) }), ride(Array(60).fill(250)));
    expect(grades()).toEqual([]);
  });

  // -- racing your best time
  const START = '2026-03-01T09:00:00.000Z';
  const racing = (over: Partial<Status> = {}) => { const s = recording(over); return { ...s, ride: { ...s.ride, start: START } }; };
  const best = (w: number): ClimbTimes => {
    const r = parseGpx(CLIMB), splits = routeSplits(r, ride(Array(2000).fill(w)), 0, 75, 'virtual')!;
    return { id: climbId(r, 'virtual'), name: r.name, total: r.total, splits, runs: [{ key: 'old', date: '2026-02-01T10:00:00Z', secs: splits[100] }] };
  };
  const runs = () => vi.mocked(fetch).mock.calls.filter(c => c[0] === '/climb/run').map(c => JSON.parse(String(c[1]!.body)));

  it('your best time rides along: how far ahead or behind you are', async () => {
    keep();
    await renderApp(racing({ climbs: [best(250)] }), ride(Array(200).fill(300)));
    const band = screen.getByRole('region', { name: 'Route' });
    expect(band).toHaveTextContent(/\d+ s ahead of your best/);
    expect(within(band).getByRole('img', { name: /your best was at [\d.]+ km by now/ })).toBeInTheDocument();
    const slower = ride(Array(200).fill(200));
    latestStream().emit('init', { history: slower, laps: [0], status: racing({ climbs: [best(250)] }) });
    expect(band).toHaveTextContent(/\d+ s behind your best/);
  });

  it('at the top the run is saved once, and says how it went', async () => {
    keep();
    const hist = ride(Array(1500).fill(300)), climbs = [best(250)];
    await renderApp(racing({ climbs }), hist);
    expect(runs()).toHaveLength(1);
    const [run] = runs();
    expect(run).toMatchObject({ id: climbs[0].id, name: 'Sa Calobra test', run: { key: `${START}@0` } });
    expect(run.run.secs).toBeLessThan(climbs[0].runs[0].secs);
    expect(screen.getByRole('region', { name: 'Route' })).toHaveTextContent(/Route complete in \d+:\d\d\. A new best, .+ faster than before\./);
    // the engine kept it: still measured against the time before
    latestStream().emit('status', racing({ climbs: addRun(climbs, run) }));
    expect(screen.getByRole('region', { name: 'Route' })).toHaveTextContent('A new best');
    expect(runs()).toHaveLength(1);
  });

  it('a route loaded after Finish waits for the next ride: the finished one is no run on it', async () => {
    window.location.hash = '#route';
    const done = finished();
    const user = await renderApp({ ...done, ride: { ...done.ride, start: START } }, ride(Array(1500).fill(300)));
    await user.upload(screen.getByLabelText('Import GPX route'), new File([CLIMB], 'climb.gpx'));
    expect(await screen.findByRole('region', { name: 'Sa Calobra test' })).toHaveTextContent('Starts when you press Start');
    latestStream().emit('status', racing());                       // Resume ride
    expect(screen.getByRole('region', { name: 'Sa Calobra test' })).not.toHaveTextContent('Route complete');
    expect(runs()).toHaveLength(0);
  });

  it('Your times: the list, and clearing it takes two presses', async () => {
    window.location.hash = '#route';
    keep();
    const b = best(250), user = await renderApp(status({ climbs: [{ ...b, runs: [...b.runs, { key: 'x', date: '2026-01-05T10:00:00Z', secs: b.runs[0].secs + 75 }] }] }));
    const box = screen.getByRole('region', { name: 'Your times' });
    const rows = within(box).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('Best');
    expect(rows[1]).toHaveTextContent('+1:15');
    await user.click(within(box).getByRole('button', { name: 'Clear times' }));
    expect(posted().some(p => String(p).startsWith('/climb/clear'))).toBe(false);
    act(() => vi.advanceTimersByTime(600));
    await user.click(within(box).getByRole('button', { name: 'Press again to clear' }));
    expect(posted()).toContain(`/climb/clear?id=${b.id}`);
  });

  it('before Start the route waits, and nothing is sent', async () => {
    keep();
    await renderApp(status({ control: control({ enabled: true, state: 'on', mode: 'sim' }) }));
    expect(screen.getByRole('region', { name: 'Route' })).toHaveTextContent('Starts with the ride.');
    expect(grades()).toEqual([]);
  });
});
