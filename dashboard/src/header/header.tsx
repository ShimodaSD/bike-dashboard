// The header: logo, trainer and heart-rate pills (they open Devices) and the ride buttons.
import type { ReactNode } from 'react';
import { WEB } from '../backend/mode';
import type { Route } from '../hooks/route';
import type { HrState, HrStatus, RideStatus, Status, TrainerState } from '../types/feed';
import { Kbd, armedCls } from '../ui/controls';
import { PRESS } from '../util/input';

// [dot colour, full label, short label for phones]
type PillRow<S> = [col: string, long: (s: S) => string, short: string];
const STATUS: Record<TrainerState, PillRow<Partial<Status>>> = {
  connected:    ['--good', s => `Trainer · ${s.device || 'connected'}`, 'Trainer'],
  demo:         ['--power', s => s.device ? `Demo · ${s.device.replace(/\s*\(demo\)$/i, '')}` : 'Demo · simulated data', 'Demo'],
  searching:    ['--warning', s => s.device ? `Looking for ${s.device}…` : 'Searching for trainer…', 'Searching…'],
  reconnecting: ['--warning', () => 'Trainer lost · reconnecting (timer paused)', 'Trainer lost'],
  starting:     ['--warning', () => 'Starting…', 'Starting…'],
  off:          ['--text-muted', () => (WEB ? 'No trainer · connect one' : 'Trainer search off'), WEB ? 'No trainer' : 'Trainer off'],
};

// Separate heart-rate device (Garmin watch broadcasting HR, chest strap ...)
const HR_STATUS: Record<HrState, PillRow<Partial<HrStatus>>> = {
  connected:    ['--good', h => `HR · ${h.device || 'connected'}`, 'HR'],
  searching:    ['--warning', h => h.device ? `HR · looking for ${h.device}` : 'HR · looking for watch or strap', 'HR…'],
  reconnecting: ['--warning', h => `HR · ${h.device || 'device'} lost, reconnecting`, 'HR lost'],
  off:          ['--text-muted', () => (WEB ? 'HR · not connected' : 'HR · off'), 'HR off'],
};
const Pill = ({ col, long, short }: { col: string; long: string; short: string }) => (
  <span className="pill"><span className="dot" style={{ background: `var(${col})` }} />
    <span className="long">{long}</span><span className="short" aria-hidden="true">{short}</span></span>);

// Sprint b logo: an italic b whose stem is the tallest bar of a rising chart and whose bowl is a wheel.
const Logo = () => (
  <svg className="logo" viewBox="0 36 212 184" aria-hidden="true" focusable="false">
    <g transform="translate(26 0) skewX(-12)">
      <rect x="20" y="168" width="22" height="48" rx="11" fill="var(--power)" />
      <rect x="54" y="128" width="22" height="88" rx="11" fill="var(--power)" />
      <rect x="88" y="40" width="24" height="176" rx="12" fill="var(--text-primary)" />
      <circle cx="158" cy="160" r="46" fill="none" stroke="var(--text-primary)" strokeWidth="24" />
      <circle cx="158" cy="160" r="12" fill="var(--hr)" />
    </g>
  </svg>
);

export interface Actions {
  finishArmed: boolean; startArmed: boolean; paused: boolean;
  counting: number | null;              // seconds left of the countdown before Start, null when none runs
  lap: () => void; finish: (fromKey?: boolean) => void; start: (fromKey?: boolean) => void; pause: () => void;
  connect: (() => void) | null;         // no trainer: Start becomes Connect trainer
}
interface HeaderProps {
  status: Partial<Status>; ride: Partial<RideStatus>; act: Actions; page: Route; onNavigate: () => void;
  tools?: ReactNode;                    // the Pop out button, first in the ride buttons
}
export function Header({ status, ride, act, page, onNavigate, tools }: HeaderProps) {
  const devicesOpen = page === 'devices';
  const recording = ride.state === 'recording';
  const [col, txt, short] = (status.state && STATUS[status.state]) || ['--text-muted', () => status.state || 'Connecting…', 'Connecting…'];
  const hr: Partial<HrStatus> = status.hr || {};
  const hrPill = hr.state && HR_STATUS[hr.state];
  return (
    <header>
      <h1><a className="home" href="#" onClick={onNavigate} aria-label="Bike, Live training: go to Live"><Logo />Bike <span>Live training</span></a></h1>
      <a className={'pills' + (devicesOpen ? ' on' : '')} href="#devices" onClick={onNavigate}
         title="Choose the trainer and heart-rate device">
        <Pill col={col} long={txt(status)} short={short} />
        {hrPill && <Pill col={hrPill[0]} long={hrPill[1](hr)} short={hrPill[2]} />}
        <span className="sr-only">Open Devices</span>
      </a>
      <div className="controls">
        {tools}
        {recording ? <>
          <button className="primary lap" onClick={act.lap} aria-keyshortcuts="L">Lap <Kbd k="L" /></button>
          <button className={'pause' + (act.paused ? ' on' : '')} onClick={act.pause} aria-keyshortcuts="P"
                  aria-pressed={act.paused}>{act.paused ? 'Resume' : 'Pause'} <Kbd k="P" /></button>
          <button className={armedCls(act.finishArmed, 'finish')} onClick={() => act.finish()} aria-keyshortcuts="F">
            {act.finishArmed ? `${PRESS} again to finish` : <>Finish <Kbd k="F" /></>}</button>
        </> : act.connect ? <button className="start" onClick={act.connect} aria-keyshortcuts="S"
                                    title="No trainer connected: connect one before you start">
          Connect trainer <Kbd k="S" /></button>
        : act.counting != null ? <button className="start counting" onClick={() => act.start()} aria-keyshortcuts="S">
          Cancel start <Kbd k="S" /></button>
        : <button className={armedCls(act.startArmed, 'start')} onClick={() => act.start()} aria-keyshortcuts="S">
          {act.startArmed ? `${PRESS} again to start` : <>{ride.state === 'finished' ? 'Start new ride' : 'Start'} <Kbd k="S" /></>}
        </button>}
      </div>
    </header>
  );
}
