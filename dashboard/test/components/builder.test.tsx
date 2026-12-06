// Workout builder on the Training page: start from a template, edit blocks, use, save, export.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkoutBuilder } from '../../src/builder/builder';
import type { Workout } from '../../src/types/workout';

beforeEach(() => {
  localStorage.clear();
  for (const k of ['workoutDraft', 'savedWorkouts'])                 // drop useStored's cache too
    window.dispatchEvent(new StorageEvent('storage', { key: 'x2max.' + k }));
});

const setup = () => {
  const setWo = vi.fn<(wo: Workout | null) => void>();
  render(<WorkoutBuilder ftp={200} setWo={setWo} />);
  return { user: userEvent.setup(), setWo };
};

describe('workout builder', () => {
  it('starts from a template and loads it as the workout', async () => {
    const { user, setWo } = setup();
    await user.click(screen.getByRole('button', { name: /Sweet spot 3 × 10 min/ }));
    expect(screen.getByLabelText('Name')).toHaveValue('Sweet spot 3 × 10 min');
    expect(screen.getByText('150 W')).toBeInTheDocument();            // warm-up end: 75 % of 200 W
    await user.click(screen.getByRole('button', { name: 'Use this workout' }));
    const wo = setWo.mock.calls[0][0]!;
    expect(wo.segs).toHaveLength(8);
    expect(wo.total).toBe(3600);
    expect(screen.getByRole('status')).toHaveTextContent('Sweet spot 3 × 10 min is loaded.');
    expect(within(screen.getByText('Saved workouts').parentElement!).getByText('Sweet spot 3 × 10 min')).toBeInTheDocument();
  });

  it('adds, edits, moves and removes blocks; a missing power blocks Use', async () => {
    const { user, setWo } = setup();
    await user.click(screen.getByRole('button', { name: /Start from scratch/ }));
    await user.click(screen.getByRole('button', { name: '+ Steady' }));
    // the new block goes before the cool-down
    expect(screen.getAllByRole('listitem').map(li => li.getAttribute('aria-label')))
      .toEqual(['Warm-up (block 1)', 'Steady (block 2)', 'Cool-down (block 3)']);
    const power = screen.getByLabelText('Power, Steady (block 2)');
    await user.clear(power);
    expect(screen.getByRole('button', { name: 'Use this workout' })).toBeDisabled();
    expect(screen.getAllByText('Set the power.').length).toBeGreaterThan(0);
    await user.type(power, '88');
    const min = screen.getByLabelText('Time, Steady (block 2), minutes');
    await user.clear(min); await user.type(min, '20');
    await user.click(screen.getByRole('button', { name: 'Move Steady (block 2) up' }));
    await user.click(screen.getByRole('button', { name: 'Remove Cool-down (block 3)' }));
    await user.click(screen.getByRole('button', { name: 'Use this workout' }));
    const wo = setWo.mock.calls[0][0]!;
    expect(wo.segs.map(s => [s.name, s.dur, s.lo])).toEqual([['Steady', 1200, 0.88], ['Warm-up', 600, 0.45]]);
  });

  it('switches to watts and back', async () => {
    const { user } = setup();
    await user.click(screen.getByRole('button', { name: /Endurance 45 min/ }));
    await user.click(screen.getByRole('button', { name: 'Watts' }));
    expect(screen.getByLabelText('Power, Steady (block 2)')).toHaveValue(136);
    await user.click(screen.getByRole('button', { name: '% FTP' }));
    expect(screen.getByLabelText('Power, Steady (block 2)')).toHaveValue(68);
  });

  it('plans by heart rate', async () => {
    const { user, setWo } = setup();
    await user.click(screen.getByRole('button', { name: /Endurance 45 min/ }));
    await user.click(screen.getByRole('button', { name: 'Heart rate' }));
    const hr = screen.getByLabelText('Heart rate, Steady (block 2)');
    expect(hr).toHaveValue(145);
    await user.clear(hr); await user.type(hr, '138');
    await user.click(screen.getByRole('button', { name: 'Use this workout' }));
    const wo = setWo.mock.calls[0][0]!;
    expect(wo.segs.find(s => s.name === 'Steady')).toMatchObject({ hr: 138, lo: null, dur: 1800 });
  });

  it('saves, closes, edits and deletes a saved workout', async () => {
    const { user, setWo } = setup();
    await user.click(screen.getByRole('button', { name: /VO2 max/ }));
    const name = screen.getByLabelText('Name');
    await user.clear(name); await user.type(name, 'Terça');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByLabelText('Name')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Use Terça' }));
    expect(setWo.mock.calls[0][0]!.name).toBe('Terça');
    await user.click(screen.getByRole('button', { name: 'Edit Terça' }));
    expect(screen.getByLabelText('Name')).toHaveValue('Terça');
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await user.click(screen.getByRole('button', { name: 'Delete Terça' }));
    expect(screen.getByRole('button', { name: 'Confirm delete Terça' })).toBeInTheDocument();
    await new Promise(r => setTimeout(r, 550));                       // armed buttons ignore an instant second press
    await user.click(screen.getByRole('button', { name: 'Confirm delete Terça' }));
    expect(screen.queryByText('Saved workouts')).not.toBeInTheDocument();
  });

  it('exports a .zwo file', async () => {
    const { user } = setup();
    const url = vi.fn(() => 'blob:x');
    Object.assign(URL, { createObjectURL: url, revokeObjectURL: () => {} });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.download).toBe('endurance-45-min.zwo');
    });
    await user.click(screen.getByRole('button', { name: /Endurance 45 min/ }));
    await user.click(screen.getByRole('button', { name: 'Export .zwo' }));
    expect(click).toHaveBeenCalledOnce();
    expect(url).toHaveBeenCalledOnce();
  });
});
