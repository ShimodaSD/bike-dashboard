// Devices page: what each slot says, connecting, dropping the trainer mid-ride, and the notice in a tab that
// can't run the ride.
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { status } from '../fixtures/status';
import type { Host } from '../../src/backend/helper';

const api = vi.hoisted(() => ({ host: null as Host | null, connect: true, demo: false, bluetooth: true, pick: vi.fn(async () => {}), send: vi.fn(async () => true) }));
vi.mock('../../src/backend/api', () => ({
  useHost: () => api.host, canConnect: () => api.connect, canRunRide: () => api.bluetooth, isDemo: () => api.demo, pickDevice: api.pick, send: api.send,
}));
import { Devices } from '../../src/devices/devices';
import { EngineNotice } from '../../src/devices/notice';

const slot = (title: string) => within(screen.getByText(title, { selector: '.flabel' }).closest('.slot') as HTMLElement);
const off = () => status({ state: 'off', connected: false, device: null, hr: { state: 'off', device: null } });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  Object.assign(api, { host: { here: true, running: true }, connect: true, demo: false, bluetooth: true });
  api.pick.mockClear(); api.send.mockClear();
});

describe('Devices', () => {
  it('connected devices, by name', () => {
    render(<Devices status={status()} recording={false} />);
    expect(slot('Trainer').getByText('THINK X2MAX')).toBeInTheDocument();
    expect(slot('Trainer').getByText(/^Connected/)).toBeInTheDocument();
    expect(slot('Heart rate').getByText('Forerunner 165')).toBeInTheDocument();
  });

  it('Connect opens the browser’s list for that role, and names the last pick', async () => {
    const user = userEvent.setup({ delay: null });
    render(<Devices status={off()} recording={false} />);
    expect(slot('Trainer').getByText('Not connected. Connect trainer and pick THINK X2MAX again.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Connect heart rate' }));
    expect(api.pick).toHaveBeenCalledWith('hr');
  });

  it('dropping the trainer mid-ride needs a second press; heart rate only one', async () => {
    const user = userEvent.setup({ delay: null });
    render(<Devices status={status()} recording />);
    await user.click(slot('Trainer').getByRole('button', { name: 'Disconnect' }));
    expect(api.send).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(600));
    await user.click(slot('Trainer').getByRole('button', { name: 'Click again (pauses the ride)' }));
    expect(api.send).toHaveBeenCalledWith('/devices/off?role=trainer');
    await user.click(slot('Heart rate').getByRole('button', { name: 'Disconnect' }));
    expect(api.send).toHaveBeenCalledWith('/devices/off?role=hr');
  });

  it('on a phone: Connect is off and says where to do it, Disconnect works', () => {
    Object.assign(api, { host: { here: false, running: true }, connect: false });
    const { rerender } = render(<Devices status={off()} recording={false} />);
    expect(screen.getByRole('button', { name: 'Connect trainer' })).toBeDisabled();
    expect(screen.getByText(/works there, not here/)).toBeInTheDocument();
    rerender(<Devices status={status()} recording={false} />);
    expect(screen.queryByRole('button', { name: 'Use another' })).not.toBeInTheDocument();
    expect(slot('Trainer').getByRole('button', { name: 'Disconnect' })).toBeEnabled();
  });
});

describe('notice in a tab that doesn’t run the ride', () => {
  it('none in the tab that does, or before the logger answered', () => {
    const { container, rerender } = render(<EngineNotice />);
    expect(container).toBeEmptyDOMElement();
    api.host = null;
    rerender(<EngineNotice />);
    expect(container).toBeEmptyDOMElement();
  });

  it('Safari on the Mac: says to open Chrome or Edge, with the address', () => {
    Object.assign(api, { host: { here: false, running: false }, bluetooth: false });
    render(<EngineNotice />);
    expect(screen.getByRole('alert')).toHaveTextContent(/Open http:\/\/localhost.* in Chrome or Edge on this computer/);
  });

  it('a second tab: says the ride runs in the other one', () => {
    api.host = { here: false, running: true };
    render(<EngineNotice />);
    expect(screen.getByRole('status')).toHaveTextContent('The ride runs in another tab');
  });
});
