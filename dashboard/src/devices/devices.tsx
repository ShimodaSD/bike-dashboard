// Devices page (#devices) of the logger's build: pick the trainer and the heart-rate source.
// The website build's is web/devices.tsx.
import { useState, type ReactNode } from 'react';
import { post } from '../backend/api';
import { useArmed } from '../hooks/hooks';
import type { DeviceChoice, DeviceKind, DeviceRole, FoundDevice, HrState, ScanStatus, Status, TrainerState } from '../types/feed';
import { armedCls } from '../ui/controls';
import { PRESS } from '../util/input';

const ROLE: Record<DeviceRole, { title: string; any: string; tip: ReactNode }> = {
  trainer: { title: 'Trainer', any: 'Any smart trainer',
             tip: 'Pedal to wake the trainer. Close Zwift and the trainer’s app (ThinkRider, Tacx Training) first: it takes one connection at a time.' },
  hr:      { title: 'Heart rate', any: 'Any heart-rate broadcast',
             tip: <>On the Forerunner turn on <b>Broadcast Heart Rate</b> (hold UP › Settings › Sensors &amp; Accessories › Wrist Heart Rate).</> },
};
const KIND: Record<DeviceKind, string> = { trainer: 'Smart trainer', hr: 'Heart-rate broadcast', other: 'Other device' };
const useUrl = (role: DeviceRole, d: FoundDevice) => `/devices/use?role=${role}&address=${encodeURIComponent(d.address)}&name=${encodeURIComponent(d.name || '')}`;

function Bars({ rssi }: { rssi: number | null }) {
  const n = rssi == null ? 0 : rssi >= -65 ? 3 : rssi >= -80 ? 2 : 1;
  const word = ['Unknown', 'Weak', 'Good', 'Strong'][n];
  return <span className="bars" role="img" aria-label={`Signal ${word}`} title={rssi == null ? word : `${word} signal (${rssi} dBm)`}>
    {[1, 2, 3].map(i => <i key={i} className={i <= n ? 'on' : ''} />)}</span>;
}

interface SlotInfo { dot: string; name: string | null | undefined; text: string; off?: boolean; on?: boolean }
function slotInfo(role: DeviceRole, status: Partial<Status>): SlotInfo {
  const s: { state?: TrainerState | HrState; device?: string | null } = role === 'trainer' ? status : (status.hr || {});
  const choice: DeviceChoice = status.devices?.[role] || { mode: 'auto' };
  const name = s.device || choice.name || choice.address;
  if (choice.mode === 'off' || s.state === 'off')
    return { dot: '--text-muted', name: choice.name || 'None', off: true,
             text: `Search is off. It won't look for ${role === 'trainer' ? 'the trainer' : 'a heart-rate broadcast'}, even after a restart, until you turn it on.` };
  if (s.state === 'connected' || s.state === 'demo')
    return { dot: '--good', name, text: 'Connected. Reconnects by itself if it drops.', on: true };
  if (s.state === 'reconnecting')
    return { dot: '--warning', name: name || ROLE[role].any, text: 'Connection lost, reconnecting…' };
  if (choice.mode === 'device') return { dot: '--warning', name, text: 'Looking for it…' };
  return { dot: '--warning', name: ROLE[role].any, text: 'Looking… or pick one below.' };
}

function Slot({ role, status, recording }: { role: DeviceRole; status: Partial<Status>; recording: boolean }) {
  const info = slotInfo(role, status);
  const choice: Partial<DeviceChoice> = status.devices?.[role] || {};
  const confirm = role === 'trainer' && recording && info.on;      // dropping the trainer pauses the ride
  const [armed, press] = useArmed(info.text);
  const searchLabel = choice.address ? `Search for ${choice.name || 'it'}` : 'Turn search on';
  const off = () => confirm ? press(() => post(`/devices/off?role=${role}`)) : post(`/devices/off?role=${role}`);
  return (
    <div className="slot">
      <span className="flabel">{ROLE[role].title}</span>
      <div className="slot-dev"><span className="dot" style={{ background: `var(${info.dot})` }} /><b title={info.name ?? undefined}>{info.name}</b></div>
      <p className="help">{info.text}</p>
      <div className="slot-act">
        {info.off ? <>
            <button className="primary" onClick={() => post(`/devices/search?role=${role}`)} title={searchLabel}>
              <span>{searchLabel}</span></button>
            {choice.address && <button onClick={() => post(`/devices/auto?role=${role}`)}><span>Search for any</span></button>}
          </> : <button className={armedCls(armed)} onClick={off}>
            <span>{armed ? `${PRESS} again (pauses the ride)` : info.on ? 'Disconnect and stop searching' : 'Stop searching'}</span></button>}
      </div>
      {!info.on && !info.off && <p className="help">{ROLE[role].tip}</p>}
    </div>
  );
}

const ROLES: DeviceRole[] = ['trainer', 'hr'];
function DeviceRow({ d, choice }: { d: FoundDevice; choice: Partial<Record<DeviceRole, DeviceChoice>> }) {
  const inUse = ROLES.find(r => (choice[r] || {}).mode !== 'off' && (choice[r] || {}).address === d.address);
  const roles = d.kind === 'other' ? ROLES : [d.kind];
  return (
    <li>
      <Bars rssi={d.rssi} />
      <span className="dname">{d.name || 'Unnamed device'}<small>{KIND[d.kind]}</small></span>
      <span className="dact">
        {inUse ? <span className="badge done">{ROLE[inUse].title}</span>
          : roles.map(r => <button key={r} className={d.kind === r ? 'primary' : ''} onClick={() => post(useUrl(r, d))}
                                   aria-label={`Use ${d.name || 'this device'} for ${ROLE[r].title.toLowerCase()}`}>
              {d.kind === 'other' ? `As ${ROLE[r].title.toLowerCase()}` : 'Connect'}</button>)}
      </span>
    </li>
  );
}

// A short Bluetooth scan when the Devices panel appears (a tab, a link, back / forward or the automatic
// open). A ref callback, stable at module level, so it runs once per mount and not on every render.
const scanOnOpen = (node: HTMLElement | null) => { if (node) post('/devices/scan'); };

export function Devices({ status, recording }: { status: Partial<Status>; recording: boolean }) {
  const scan: Partial<ScanStatus> = status.scan || {};
  const choice = status.devices || {};
  const [showOther, setShowOther] = useState(false);
  const scanning = scan.state === 'scanning';
  const found = scan.found || [];
  const main = found.filter(d => d.kind !== 'other'), other = found.filter(d => d.kind === 'other');
  return (
    <section className="devices" ref={scanOnOpen}>
      <div className="slots">
        <Slot role="trainer" status={status} recording={recording} />
        <Slot role="hr" status={status} recording={recording} />
      </div>
      <div className="nearby">
        <div className="head">
          <h3>Nearby</h3>
          <button onClick={() => post('/devices/scan')} disabled={scanning}>{scanning ? 'Scanning…' : 'Scan again'}</button>
        </div>
        <ul aria-busy={scanning}>
          {main.map(d => <DeviceRow key={d.address} d={d} choice={choice} />)}
          {showOther && other.map(d => <DeviceRow key={d.address} d={d} choice={choice} />)}
        </ul>
        {!main.length && <p className="empty">
          {scanning ? 'Looking for trainers and heart-rate broadcasts…'
            : scan.state === 'error' ? `Bluetooth scan failed: ${scan.error}`
            : scan.state === 'done' ? 'No trainer or heart-rate broadcast found. Pedal to wake the trainer, check Broadcast Heart Rate on the watch, then scan again.'
            : ''}</p>}
        {other.length > 0 && <button className="quiet" onClick={() => setShowOther(o => !o)} aria-expanded={showOther}>
          {showOther ? 'Hide other devices' : `Show other devices (${other.length})`}</button>}
      </div>
    </section>
  );
}
