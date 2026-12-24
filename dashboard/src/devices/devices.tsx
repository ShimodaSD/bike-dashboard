// Devices page (#devices): the trainer and the heart-rate source. There is no scan list here: Connect opens
// the browser's own Bluetooth list (browsers only show it for a press), in the tab that runs the ride.
import type { ReactNode } from 'react';
import { useArmed } from '../hooks/hooks';
import { canConnect, isDemo, pickDevice, send, useHost } from '../backend/api';
import { WEB } from '../backend/mode';
import type { DeviceRole, HrState, Status, TrainerState } from '../types/feed';
import { armedCls } from '../ui/controls';
import { PRESS } from '../util/input';

const ROLE: Record<DeviceRole, { title: string; connect: string; tip: ReactNode }> = {
  trainer: { title: 'Trainer', connect: 'Connect trainer',
             tip: 'Pedal to wake the trainer, then pick it in the list. Close Zwift and the trainer’s app (ThinkRider, Tacx Training) first: it takes one connection at a time.' },
  hr:      { title: 'Heart rate', connect: 'Connect heart rate',
             tip: <>A chest strap, or a Garmin watch with <b>Broadcast Heart Rate</b> on (hold UP › Settings › Sensors &amp; Accessories › Wrist Heart Rate). Optional.</> },
};

function Slot({ role, status, recording }: { role: DeviceRole; status: Partial<Status>; recording: boolean }) {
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
          ? <button className={armedCls(armed)} onClick={off}>
              <span>{armed ? `${PRESS} again (pauses the ride)` : on ? 'Disconnect' : 'Stop'}</span></button>
          : <button className="primary" onClick={() => { void pickDevice(role); }} disabled={!canConnect()}>
              <span>{ROLE[role].connect}</span></button>}
        {on && !isDemo() && canConnect() && <button className="quiet" onClick={() => { void pickDevice(role); }}><span>Use another</span></button>}
      </div>
      {!on && <p className="help">{ROLE[role].tip}</p>}
    </div>
  );
}

export function Devices({ status, recording }: { status: Partial<Status>; recording: boolean }) {
  const elsewhere = useHost()?.here === false;                       // the ride runs in another tab
  return (
    <section className="devices">
      <div className="slots">
        <Slot role="trainer" status={status} recording={recording} />
        <Slot role="hr" status={status} recording={recording} />
      </div>
      <div className="nearby web-help">
        <h3>How it connects</h3>
        {elsewhere
          ? <p className="help">The Chrome or Edge tab that runs the ride connects to the devices, so <b>Connect</b> works there, not here.
              You can disconnect them from here.</p>
          : <p className="help"><b>Connect</b> opens your browser’s Bluetooth list: pick the trainer (or the strap) and press Pair.
              If a device drops, the page reconnects by itself. After a reload the browser wants you to press Connect and pick it again.</p>}
        <p className="help">Works in Chrome or Edge on a computer{WEB ? ' or an Android phone. Safari and iPhone' : '. Safari and Firefox'} can’t connect to Bluetooth devices from a web page.</p>
        {WEB && !isDemo() && <p className="help">No trainer at hand? <a href="?demo">Try the demo ride</a> with a simulated trainer and watch.</p>}
      </div>
    </section>
  );
}
