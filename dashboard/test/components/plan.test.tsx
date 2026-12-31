// The Plan page in the whole dashboard, against a fake logger: asking, the plan, loading and saving a session.
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanBlock, PlanResult } from '../../src/types/coach';
import type { Status } from '../../src/types/feed';
import { FakeEventSource, latestStream } from '../fixtures/eventsource';
import { ride } from '../fixtures/ride';
import { status } from '../fixtures/status';

vi.mock('../../src/charts/charts', () => ({ Charts: () => <div data-testid="charts" /> }));

const b = (over: Partial<PlanBlock>): PlanBlock => ({
  kind: 'steady', seconds: 0, from_pct: 0, to_pct: 0, repeats: 0, on_seconds: 0, on_pct: 0, off_seconds: 0, off_pct: 0, cadence_rpm: 0, ...over });
const BLOCKS = [b({ kind: 'warmup', seconds: 600, from_pct: 45, to_pct: 75 }),
                b({ kind: 'intervals', repeats: 3, on_seconds: 600, on_pct: 90, off_seconds: 300, off_pct: 55 }),
                b({ kind: 'cooldown', seconds: 300, from_pct: 65, to_pct: 45 })];
const result = (over: Partial<PlanResult['plan']> = {}): PlanResult => ({
  plan: { readiness: 'normal', headline: 'Sweet spot today.', health: 'Form is neutral and you slept 7 h 40.', advice: 'Stop if your legs feel empty.',
          days: [{ date: '2026-12-25', effort: 'moderate', name: 'Sweet spot 3 x 10 min', why: 'You are fresh enough.', blocks: BLOCKS }], ...over },
  used: { activities: 4, sleep: 7, hrv: 7 }, garmin_note: null, model: 'claude-opus-5-5' });
const COACH = { claude: true, garmin: true, model: 'claude-opus-5-5' };
const RIDES = [{ id: 'x2max_a/session_1hz.csv', start: '2026-12-23T18:00:00Z', secs: 3600, moving: 3600, km: 30, kj: 720, avg_w: 180, np_w: 200,
                 max_w: 400, avg_hr: 140, max_hr: 170, best: { 1200: 210 }, ftp_w: 200, kg: 72 }];

// The logger's answers; /coach/plan answers `plan()`.
function answer(plan: () => Response | Promise<Response>, log: () => Response = () => new Response(JSON.stringify({ rides: RIDES, ftp_tests: [] }))) {
  vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
    const path = String(input).split('?')[0];
    return path === '/coach/plan' ? plan() : path === '/log' ? log() : path === '/log/garmin' ? new Response(JSON.stringify({ rides: [] })) : new Response('ok');
  });
}
const json = (v: unknown, init?: ResponseInit) => new Response(JSON.stringify(v), init);
const calls = (path: string) => vi.mocked(fetch).mock.calls.filter(c => c[0] === path);
const bodyOf = (path: string) => JSON.parse(String(calls(path)[0][1]?.body));

async function openPlan(st: Partial<Status> = {}) {
  vi.resetModules();                                // fresh feed, settings and question
  window.location.hash = '#plan';
  const { App } = await import('../../src/app');
  const user = userEvent.setup({ delay: null });
  render(<App />);
  latestStream().emit('init', { history: ride([]), laps: [0], status: status({ coach: COACH, ...st }) });
  await act(async () => {});
  return user;
}
async function go(hash: string) {
  await act(async () => { window.location.hash = hash; window.dispatchEvent(new HashChangeEvent('hashchange')); });
}

beforeEach(() => {
  FakeEventSource.all = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  localStorage.clear();
  localStorage.setItem('x2max.ftp', '200');
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date('2026-12-25T09:00:00'));                    // a Friday
});

describe('Plan page', () => {
  it('shows fitness, fatigue and form, and sends nothing to Claude by itself', async () => {
    answer(() => json(result()));
    await openPlan();
    expect(screen.getByRole('link', { name: 'Plan' })).toHaveAttribute('aria-current', 'page');
    const nums = within(await screen.findByRole('region', { name: 'Where you are today' })).getAllByRole('definition');
    expect(Number(nums[0].textContent)).toBeGreaterThan(0);
    expect(calls('/coach/plan')).toHaveLength(0);
    expect(screen.getByText(/Sends your training log, .*sleep and HRV, to Anthropic/)).toBeInTheDocument();
  });

  it('plans today, loads the session for the next ride and saves it to Training', async () => {
    answer(() => json(result()));
    const user = await openPlan();
    await user.type(screen.getByLabelText(/How you feel/), 'Heavy legs');
    await user.selectOptions(screen.getByLabelText('Time per ride, at most'), '1 h 15 min');
    await user.click(screen.getByRole('button', { name: 'Plan today' }));
    const card = await screen.findByRole('region', { name: 'Your plan: Today' });
    expect(bodyOf('/coach/plan')).toMatchObject({ days: [{ date: '2026-12-25', can_ride: true }],
      request: { minutes: 75, note: 'Heavy legs' }, rider: { ftp_w: 200, ftp_set: true }, training_log: { rides: [{ day: '2026-12-23' }] } });
    expect(card).toHaveTextContent('Ready to train');
    expect(card).toHaveTextContent('Form is neutral and you slept 7 h 40.');
    expect(card).toHaveTextContent('1 h · load about 62');                        // worked out here, not by Claude
    expect(card).toHaveTextContent('3 × 10 min at 180 W, 5 min at 110 W between');
    expect(card).toHaveTextContent('from your training log, 4 Garmin activities, sleep and HRV.');
    expect(screen.getByLabelText(/How you feel/)).toHaveValue('');                // it was about this plan

    await user.click(within(card).getByRole('button', { name: 'Use Sweet spot 3 x 10 min' }));
    expect(bodyOf('/workout')).toMatchObject({ name: 'Sweet spot 3 x 10 min', total: 3600 });
    expect(card).toHaveTextContent('Loaded. It starts when you press Start.');

    await user.click(within(card).getByRole('button', { name: 'Save Sweet spot 3 x 10 min' }));
    expect(within(card).getByRole('button', { name: /is saved/ })).toBeDisabled();
    await go('#train');
    expect(screen.getByText('Saved workouts').parentElement).toHaveTextContent('Sweet spot 3 x 10 min · 1:00:00');
  });

  it('plans the week around the days the rider can ride', async () => {
    answer(() => json(result({ days: [
      { date: '2026-12-25', effort: 'moderate', name: 'Sweet spot', why: 'Fresh.', blocks: BLOCKS },
      { date: '2026-12-26', effort: 'rest', name: 'Rest day', why: 'You can’t ride.', blocks: [] },
      { date: '2026-12-27', effort: 'easy', name: 'Easy hour', why: 'Recover.', blocks: [b({ seconds: 3600, from_pct: 60 })] }] })));
    const user = await openPlan();
    await user.click(screen.getByRole('button', { name: 'This week' }));
    expect(screen.getAllByRole('checkbox').map(c => c.closest('label')!.textContent)).toHaveLength(3);
    await user.click(screen.getByRole('checkbox', { name: 'Saturday' }));
    await user.click(screen.getByRole('button', { name: 'Plan this week' }));
    const card = await screen.findByRole('region', { name: /^Your plan: / });
    expect(bodyOf('/coach/plan').days.map((d: { can_ride: boolean }) => d.can_ride)).toEqual([true, false, true]);
    expect(card).toHaveTextContent('2 rides · 2 h · load about 98');
    expect(within(card).getAllByRole('button', { name: /^Use / })).toHaveLength(2);        // none on the rest day
  });

  it('asks for a day to ride before asking Claude', async () => {
    answer(() => json(result()));
    localStorage.setItem('x2max.planPrefs', JSON.stringify({ scope: 'week', minutes: 60, goal: 'fitness', rideDays: [0, 1] }));
    const user = await openPlan();
    await user.click(screen.getByRole('button', { name: 'Plan this week' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Pick at least one day you can ride.');
    expect(calls('/coach/plan')).toHaveLength(0);
  });

  it('keeps waiting for the plan while the rider is on another page, and asks once', async () => {
    let give!: (r: Response) => void;
    answer(() => new Promise<Response>(r => { give = r; }));
    const user = await openPlan();
    await user.click(screen.getByRole('button', { name: 'Plan today' }));
    expect(await screen.findByRole('button', { name: 'Claude is planning…' })).toBeDisabled();
    await go('#rides');
    await go('#plan');
    expect(screen.getByRole('button', { name: 'Claude is planning…' })).toBeDisabled();
    await go('');
    await act(async () => { give(json(result())); });
    await go('#plan');
    expect(await screen.findByRole('region', { name: 'Your plan: Today' })).toHaveTextContent('Sweet spot today.');
    expect(calls('/coach/plan')).toHaveLength(1);
  });

  it('a failed question says why and keeps the plan and the note', async () => {
    answer(() => json({ error: 'Too many requests to Claude right now. Try again in a minute.' }, { status: 503 }));
    localStorage.setItem('x2max.trainingPlan', JSON.stringify({ id: 'p', at: +new Date('2026-12-25T07:00:00'), scope: 'day', days: ['2026-12-25'], log: true,
      answer: result().plan, used: result().used, garminNote: null }));
    const user = await openPlan();
    await user.type(screen.getByLabelText(/How you feel/), 'Tired');
    await user.click(screen.getByRole('button', { name: 'Plan today' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many requests to Claude');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
    expect(screen.getByLabelText(/How you feel/)).toHaveValue('Tired');
    expect(screen.getByRole('region', { name: 'Your plan: Today' })).toBeInTheDocument();
  });

  it('a session that breaks the rules cannot be loaded', async () => {
    answer(() => json(result({ days: [{ date: '2026-12-25', effort: 'hard', name: 'Sprints', why: 'Go.', blocks: [b({ seconds: 600, from_pct: 250 })] }] })));
    const user = await openPlan();
    await user.click(screen.getByRole('button', { name: 'Plan today' }));
    const card = await screen.findByRole('region', { name: 'Your plan: Today' });
    expect(card).toHaveTextContent('This session can\'t be loaded: It asks for more than 200 % of your FTP.');
    expect(within(card).queryByRole('button', { name: /^Use/ })).toBeNull();
  });

  it('says when the plan was made without the training log', async () => {
    answer(() => json(result()), () => new Response('', { status: 500 }));
    const user = await openPlan();
    expect(await screen.findByRole('alert')).toHaveTextContent('Your training log couldn\'t be read.');
    await user.click(screen.getByRole('button', { name: 'Plan today' }));
    expect(await screen.findByRole('region', { name: 'Your plan: Today' })).toHaveTextContent('it isn’t in this plan');
    expect(bodyOf('/coach/plan').training_log).toBeNull();
  });

  it('a plan from last week says it is over and offers nothing to ride', async () => {
    answer(() => json(result()));
    localStorage.setItem('x2max.trainingPlan', JSON.stringify({ id: 'p', at: +new Date('2026-12-18T09:00:00'), scope: 'day', days: ['2026-12-18'], log: true,
      answer: { ...result().plan, days: [{ ...result().plan.days[0], date: '2026-12-18' }] }, used: result().used, garminNote: null }));
    await openPlan();
    const card = screen.getByRole('region', { name: /^Your plan: / });
    expect(card).toHaveTextContent('This plan is over.');
    expect(within(card).queryByRole('button')).toBeNull();
    expect(card).not.toHaveTextContent('Ready to train');
  });

  it('warns while the FTP was never set, and tells Claude', async () => {
    answer(() => json(result()));
    localStorage.removeItem('x2max.ftp');
    const user = await openPlan();
    expect(screen.getByText(/still the default 200 W/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Plan today' }));
    await screen.findByRole('region', { name: 'Your plan: Today' });
    expect(bodyOf('/coach/plan').rider.ftp_set).toBe(false);
  });

  it('without an API key it says how to add one', async () => {
    answer(() => json(result()));
    await openPlan({ coach: { claude: false, garmin: false, model: 'claude-opus-5-5' } });
    expect(screen.getByRole('region', { name: 'Ask for a plan' })).toHaveTextContent('Add ANTHROPIC_API_KEY to the .env file');
    expect(screen.queryByRole('button', { name: /^Plan/ })).toBeNull();
    expect(screen.getByText(/can't see your sleep and HRV/)).toBeInTheDocument();
  });
});
