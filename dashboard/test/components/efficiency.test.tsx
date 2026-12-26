// The Efficiency part of the training log: its words, the chart and the same numbers as a table.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { efficiencyTrend } from '../../src/log/efficiency';
import { Efficiency } from '../../src/log/efficiency-chart';
import { addDays, entries, type LogRide } from '../../src/log/load';

const TODAY = '2026-12-20';
const ride = (ago: number, np: number, over: Partial<LogRide> = {}): LogRide => ({
  id: `r${ago}`, start: `${addDays(TODAY, -ago)}T18:00:00`, secs: 3600, moving: 3600, km: 30, kj: 600, avg_w: np - 2, np_w: np,
  max_w: 250, avg_hr: 135, max_hr: 150, hr_secs: 3600, best: {}, ftp_w: 250, kg: null, ...over });
const trend = (rides: LogRide[]) => efficiencyTrend(entries(rides, [], { results: [], src: { mode: 'tests' }, ftp: 250, hr: null }), TODAY);
const RIDES = [ride(80, 162), ride(70, 162), ride(50, 162), ride(20, 180), ride(10, 180), ride(4, 180), ride(2, 210, { avg_w: 170 })];

beforeEach(() => { vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(700); });   // jsdom has no layout
afterEach(() => vi.restoreAllMocks());

describe('Efficiency', () => {
  it('says how the last weeks compare', () => {
    render(<Efficiency trend={trend(RIDES)} />);
    const box = screen.getByRole('region', { name: 'Efficiency' });
    expect(within(box).getByText('1.33', { selector: 'b' })).toBeInTheDocument();
    expect(box).toHaveTextContent('Up 11 % on the 6 weeks before');
    expect(box).toHaveTextContent('1 of 7 rides aren’t compared.');
    expect(screen.getByRole('img', { name: /^6 rides compared\. Up 11 %/ })).toBeInTheDocument();
  });
  it('arrow keys read the rides, from the newest back', async () => {
    const user = userEvent.setup();
    render(<Efficiency trend={trend(RIDES)} />);
    screen.getByRole('img').focus();
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('status')).toHaveTextContent('180 W NP at 135 bpm');
    await user.keyboard('{ArrowLeft}{ArrowLeft}{ArrowLeft}');
    expect(screen.getByRole('status')).toHaveTextContent('162 W NP at 135 bpm');
  });
  it('the table has every ride, and why one isn’t compared', async () => {
    const user = userEvent.setup();
    render(<Efficiency trend={trend(RIDES)} />);
    await user.click(screen.getByRole('button', { name: 'Show all as table' }));
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(7);
    expect(rows[0]).toHaveTextContent('No, uneven power');
    expect(rows[1]).toHaveTextContent('1.33180135Yes');
  });
  it('with nothing to compare yet: the table, no chart', () => {
    render(<Efficiency trend={trend([ride(2, 210, { avg_w: 170 })])} />);
    expect(screen.getByText(/none yet/)).toBeInTheDocument();
    expect(screen.getByRole('table')).toHaveTextContent('No, uneven power');
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });
  it('without rides it says what it needs', () => {
    render(<Efficiency trend={trend([])} />);
    expect(screen.getByText(/Ride with power and heart rate for 20 minutes/)).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });
});
