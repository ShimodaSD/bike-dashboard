// Website build: the Devices page and the notice at the top. There is no scan list here: Connect
// opens the browser's own Bluetooth list (browsers only show it for a press), and the page
// reconnects to the same devices by itself on the next visit where the browser allows it.
import type { ReactNode } from 'react';
import { useArmed } from '../hooks/hooks';
import { bluetoothMissing, isDemo, pickDevice, send } from '../backend/api';
import type { DeviceRole, HrState, Status, TrainerState } from '../types/feed';

const PRESS = typeof window !== 'undefined' && window.matchMedia('(hover: none)').matches ? 'Tap' : 'Click';

const ROLE: Record<DeviceRole, { title: string; connect: string; tip: ReactNode }> = {
  trainer: { title: 'Trainer', connect: 'Connect trainer',
             tip: 'Pedal to wake the trainer, then pick it in the list. Close Zwift and the trainer’s app (ThinkRider, Tacx Training) first: it takes one connection at a time.' },
  hr:      { title: 'Heart rate', connect: 'Connect heart rate',
             tip: <>A chest strap, or a Garmin watch with <b>Broadcast Heart Rate</b> on (hold UP › Settings › Sensors &amp; Accessories › Wrist Heart Rate). Optional.</> },
};

function WebSlot({ role, status, recording }: { role: DeviceRole; status: Partial<Status>; recording: boolean }) {
  const s: { state?: TrainerState | HrState; device?: string | null } = role === 'trainer' ? status : (status.hr || {});
  const choice = status.devices?.[role];
  const on = s.state === 'connected' || s.state === 'demo';
  const busy = s.state === 'searching' || s.state === 'reconnecting';
  const name = s.device || choice?.name || (on || busy ? ROLE[role].title : 'None');
  const confirm = role === 'trainer' && recording && on;                // dropping the trainer pauses the ride
  const [armed, press] = useArmed(s.state);
  const off = () => { const go = () => { void send(`/devices/off?role=${role}`); }; return confirm ? press(go) : go(); };
  const dot = on ? '--good' : busy ? '--warning' : '--text-muted';
  const text = on ? 'Connected. Reconnects by itself if it drops.'
             : s.state === 'reconnecting' ? 'Connection lost, reconnecting…'
             : s.state === 'searching' ? 'Connecting…'
             : choice?.name ? `Not connected. ${ROLE[role].connect} and pick ${choice.name} again.` : 'Not connected.';
  return (
    <div className="slot">
      <span className="flabel">{ROLE[role].title}</span>
      <div className="slot-dev"><span className="dot" style={{ background: `var(${dot})` }} /><b title={name}>{name}</b></div>
      <p className="help">{text}</p>
      <div className="slot-act">
        {on || busy
          ? <button className={armed ? 'danger armed' : ''} onClick={off}>
              <span>{armed ? `${PRESS} again (pauses the ride)` : on ? 'Disconnect' : 'Stop'}</span></button>
          : <button className="primary" onClick={() => { void pickDevice(role); }} disabled={bluetoothMissing()}>
              <span>{ROLE[role].connect}</span></button>}
        {on && !isDemo() && <button className="quiet" onClick={() => { void pickDevice(role); }}><span>Use another</span></button>}
      </div>
      {!on && <p className="help">{ROLE[role].tip}</p>}
    </div>
  );
}

export function WebDevices({ status, recording }: { status: Partial<Status>; recording: boolean }) {
  return (
    <section className="devices">
      <div className="slots">
        <WebSlot role="trainer" status={status} recording={recording} />
        <WebSlot role="hr" status={status} recording={recording} />
      </div>
      <div className="nearby web-help">
        <h3>How it connects</h3>
        <p className="help"><b>Connect</b> opens your browser’s Bluetooth list: pick the trainer (or the strap) and press Pair.
          The browser remembers it, so next time this page reconnects by itself.</p>
        <p className="help">Works in Chrome or Edge on a computer or an Android phone. Safari and iPhone can’t connect to Bluetooth devices from a web page.</p>
        {!isDemo() && <p className="help">No trainer at hand? <a href="?demo">Try the demo ride</a> with a simulated trainer and watch.</p>}
      </div>
    </section>
  );
}

/** Top of every page: no Bluetooth in this browser, or the demo ride. */
export function WebNotice() {
  if (isDemo()) return (
    <div className="web-notice demo" role="status">Demo ride: a simulated trainer and watch. Nothing is saved.
      {' '}<a href={location.pathname}>Leave the demo</a></div>);
  if (bluetoothMissing()) return (
    <div className="web-notice" role="alert">This browser can’t connect to Bluetooth devices. Open this page in
      {' '}<b>Chrome</b> or <b>Edge</b> on a computer or an Android phone (Safari and iPhone don’t support it).
      {' '}<a href="?demo">Try the demo ride</a></div>);
  return null;
}
