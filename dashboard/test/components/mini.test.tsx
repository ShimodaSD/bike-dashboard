// Mini view: ride time, speed, heart rate and cadence, popped out into a window of their own.
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it } from 'vitest';
import { MiniButton, MiniPortal, MiniView } from '../../src/mini/mini';
import type { LiveValues } from '../../src/types/feed';

const LIVE: LiveValues = { power_w: 210, cadence_rpm: 88.4, speed_kmh: 32.46, heart_rate_bpm: 141 };

it('shows only the four numbers', () => {
  render(<MiniView mode="recording" paused={false} seconds={3725} live={LIVE} />);
  const cells = [...document.querySelectorAll('.mini-cell')].map(c => c.textContent);
  expect(cells).toEqual(['Time1:02:05', 'Speed32.5km/h', 'HR141bpm', 'Cadence88rpm']);
});

it('says paused, and dashes for missing numbers', () => {
  render(<MiniView mode="recording" paused seconds={60} live={{ ...LIVE, heart_rate_bpm: null, speed_kmh: null }} />);
  expect(screen.getByText('Paused')).toBeInTheDocument();
  expect(document.querySelector('.mini-cell.hr .mini-value')).toHaveTextContent('–');
  expect(document.querySelector('.mini-cell.speed .mini-value')).toHaveTextContent('–');
});

// A stand-in for the Picture-in-Picture window: its own document, closed with pagehide.
function fakePip() {
  const doc = document.implementation.createHTMLDocument('');
  const handlers: (() => void)[] = [];
  const w = { document: doc, focus() {}, addEventListener: (_: string, fn: () => void) => handlers.push(fn),
              close: () => handlers.forEach(h => h()) };
  (window as unknown as { documentPictureInPicture: unknown }).documentPictureInPicture = { requestWindow: async () => w };
  return w;
}
afterEach(() => { delete (window as unknown as { documentPictureInPicture?: unknown }).documentPictureInPicture; });

it('Pop out renders the numbers in the new window, and Close mini closes it', async () => {
  const user = userEvent.setup();
  const w = fakePip();
  render(<><MiniButton /><MiniPortal mode="recording" paused={false} seconds={90} live={LIVE} /></>);
  await user.click(screen.getByRole('button', { name: 'Pop out' }));
  const mini = within(w.document.body);
  expect(mini.getByText('1:30')).toBeTruthy();         // (toBeInTheDocument only knows the main document)
  expect(mini.getByText('HR')).toBeTruthy();
  expect(document.querySelector('.mini')).toBeNull();          // not in the dashboard itself
  await user.click(screen.getByRole('button', { name: 'Close mini' }));
  act(() => {});
  expect(screen.getByRole('button', { name: 'Pop out' })).toHaveAttribute('aria-pressed', 'false');
});

it('shows cadence and speed of 0 when stopped, a dash only without data', () => {
  render(<MiniView mode="recording" paused={false} seconds={5} live={{ ...LIVE, cadence_rpm: 0, speed_kmh: 0, heart_rate_bpm: 0 }} />);
  expect(document.querySelector('.mini-cell.cad .mini-value')).toHaveTextContent('0rpm');
  expect(document.querySelector('.mini-cell.speed .mini-value')).toHaveTextContent('0.0km/h');
  expect(document.querySelector('.mini-cell.hr .mini-value')).toHaveTextContent('–bpm');
});
