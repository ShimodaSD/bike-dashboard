// Settings page (#settings).
import { useState } from 'react';
import { post } from '../backend/api';
import { WEB } from '../backend/mode';
import { useArmed } from '../hooks/hooks';
import { HrZonesSettings } from '../hr/hr-settings';
import type { HrSettings } from '../hr/zones';
import { PageHead } from '../nav/nav';
import { Kbd, armedCls } from '../ui/controls';
import { PRESS } from '../util/input';
import { LEVELS, PROFILE_SOURCE, fmtWkg, levelOf, type ProfileSex } from '../util/profile';
import type { VoiceSettings } from '../voice/cues';
import { VoiceSettingsPanel } from '../voice/voice-settings';

export type LiveRate = 'auto' | 'fast' | 'saver';

// The draft is what is typed; it is committed on blur / Enter. Keyed by the saved value, so a new
// FTP or weight (from here or another tab) starts a fresh draft instead of an effect copying it in.
function FtpField({ ftp, setFtp }: { ftp: number; setFtp: (v: number) => void }) {
  const [ftpDraft, setFtpDraft] = useState(String(ftp));
  const [ftpErr, setFtpErr] = useState(false);
  const commitFtp = () => {
    const v = Math.round(+ftpDraft);
    if (v >= 50 && v <= 600) { setFtp(v); setFtpDraft(String(v)); setFtpErr(false); } else { setFtpErr(true); setFtpDraft(String(ftp)); }
  };
  return (
    <div className="field">
      <label htmlFor="ftp">FTP</label>
      <div className="inline">
        <input id="ftp" type="number" inputMode="numeric" min="50" max="600" step="1" value={ftpDraft}
               aria-invalid={ftpErr} aria-describedby="ftp-help"
               onChange={e => { setFtpDraft(e.target.value); setFtpErr(false); }} onBlur={commitFtp}
               onKeyDown={e => e.key === 'Enter' && e.currentTarget.blur()} /> W
      </div>
      <p id="ftp-help" className={'help' + (ftpErr ? ' err' : '')}>
        {ftpErr ? 'FTP must be between 50 and 600 W. Kept ' + ftp + ' W.' : 'Sets the power zones and the FTP line.'}</p>
    </div>
  );
}

function WeightField({ kg, setKg, ftp, sex }: { kg: number | null; setKg: (v: number | null) => void; ftp: number; sex: ProfileSex }) {
  // typed as text so a half-typed "7" or a comma ("72,5") isn't wiped while typing
  const [kgDraft, setKgDraft] = useState(kg == null ? '' : String(kg));
  const [kgErr, setKgErr] = useState(false);
  const commitKg = () => {
    const t = kgDraft.trim().replace(',', '.'), v = Math.round(+t * 10) / 10;
    if (t === '') { setKg(null); setKgErr(false); }
    else if (v >= 30 && v <= 200) { setKg(v); setKgDraft(String(v)); setKgErr(false); }
    else setKgErr(true);
  };
  return (
    <div className="field">
      <label htmlFor="kg">Weight</label>
      <div className="inline">
        <input id="kg" type="text" inputMode="decimal" value={kgDraft} aria-invalid={kgErr}
               onChange={e => { setKgDraft(e.target.value); setKgErr(false); }} onBlur={commitKg}
               onKeyDown={e => e.key === 'Enter' && e.currentTarget.blur()} /> kg
      </div>
      <p className={'help' + (kgErr ? ' err' : '')}>
        {kgErr ? 'Weight must be between 30 and 200 kg.' : 'Used for W/kg and saved with each ride. FTP and weight are remembered in this browser.'}</p>
      {kg && !kgErr ? <FtpWkg ftp={ftp} kg={kg} sex={sex} /> : null}
    </div>
  );
}

// FTP per kg and its level on Coggan's power profile, with the next level up as a target.
function FtpWkg({ ftp, kg, sex }: { ftp: number; kg: number; sex: ProfileSex }) {
  const wkg = ftp / kg, level = levelOf('ft', wkg, sex);
  return (
    <p className="wkg-level" aria-live="polite">
      FTP <b>{fmtWkg(wkg)} W/kg</b> · <b>{level}</b>
      <small title={PROFILE_SOURCE}> on Coggan&apos;s power profile</small>
    </p>
  );
}

interface SettingsProps {
  ftp: number; setFtp: (v: number) => void; kg: number | null; setKg: (v: number | null) => void;
  sex: ProfileSex; setSex: (v: ProfileSex) => void;
  onCsv: () => void; canCsv: boolean; smooth: number; setSmooth: (v: number) => void;
  liveRate: LiveRate; setLiveRate: (v: LiveRate) => void; recording: boolean;
  hr: HrSettings; setHr: (v: HrSettings) => void;
  voice: VoiceSettings; setVoice: (v: VoiceSettings) => void;
  countdown: number; setCountdown: (v: number) => void;
}
// Grouped by what the rider is changing: about you, how the live numbers look, the data on disk.
// The workout and FTP test are on the Training page (train/train.tsx); Climb feel is in the
// Trainer control band on Live (control/climb-feel.tsx).
export function Settings({ ftp, setFtp, kg, setKg, sex, setSex, onCsv, canCsv, smooth, setSmooth, liveRate, setLiveRate, recording, hr, setHr, voice, setVoice, countdown, setCountdown }: SettingsProps) {
  return (
    <section className="page" aria-labelledby="settings-h">
      <PageHead id="settings-h" title="Settings" />
      <section className="settings" aria-labelledby="set-you">
        <h3 id="set-you">You</h3>
        <FtpField key={ftp} ftp={ftp} setFtp={setFtp} />
        <WeightField key={kg ?? ''} kg={kg} setKg={setKg} ftp={ftp} sex={sex} />
        <div className="field">
          <label htmlFor="profile-sex">Power profile</label>
          <div className="inline">
            <select id="profile-sex" value={sex} onChange={e => setSex(e.target.value as ProfileSex)}>
              <option value="m">Men&apos;s table</option>
              <option value="f">Women&apos;s table</option>
            </select>
          </div>
          <p className="help">Which of Coggan&apos;s tables rates your W/kg, from {LEVELS[LEVELS.length - 1]} to {LEVELS[0]}.</p>
        </div>
      </section>
      <HrZonesSettings hr={hr} setHr={setHr} />
      <section className="settings" aria-labelledby="set-live">
        <h3 id="set-live">Live numbers</h3>
        <div className="field">
          <label htmlFor="smooth">Power number</label>
          <div className="inline">
            <select id="smooth" value={smooth} onChange={e => setSmooth(+e.target.value)}>
              <option value={0}>Instant</option>
              <option value={3}>3 s average</option>
              <option value={5}>5 s average</option>
            </select>
          </div>
          <p className="help">Instant shows each reading from the trainer. Averages are steadier.</p>
        </div>
        <div className="field">
          <label htmlFor="liverate">Live updates</label>
          <div className="inline">
            <select id="liverate" value={liveRate} onChange={e => setLiveRate(e.target.value as LiveRate)}>
              <option value="auto">Automatic</option>
              <option value="fast">Instant</option>
              <option value="saver">Battery saver (2 per second)</option>
            </select>
          </div>
          <p className="help">Automatic is instant on a computer and battery saver on a phone or tablet.</p>
        </div>
        <div className="field">
          <label htmlFor="countdown">Countdown at Start and Resume</label>
          <div className="inline">
            <select id="countdown" value={countdown} onChange={e => setCountdown(+e.target.value)}>
              <option value={0}>Off</option>
              <option value={3}>3 seconds</option>
              <option value={5}>5 seconds</option>
              <option value={10}>10 seconds</option>
            </select>
          </div>
          <p className="help">Time to get on the bike after pressing Start or Resume. Recording begins when it reaches zero.</p>
        </div>
      </section>
      <VoiceSettingsPanel cfg={voice} setCfg={setVoice} />
      <section className="settings" aria-labelledby="set-data">
        <h3 id="set-data">{WEB ? 'Ride data' : 'Ride data and logger'}</h3>
        <div className="field">
          <span className="flabel">This ride</span>
          <div className="inline"><button onClick={onCsv} disabled={!canCsv}>Export CSV</button></div>
          <p className="help">{WEB ? 'The 1-second data of this ride, for a spreadsheet.' : 'The logger also writes a CSV and a .FIT file to its ride folder.'}</p>
        </div>
        <div className="field">
          <span className="flabel">Clear data</span>
          <ClearData recording={recording} />
        </div>
        {!WEB && <div className="field">
          <span className="flabel">Logger</span>
          <StopLogger />
        </div>}
      </section>
      <section className="settings" aria-labelledby="set-tips">
        <h3 id="set-tips">Tips</h3>
        <div className="field wide">
          <p className="help">Garmin watch heart rate: turn on <b>Broadcast Heart Rate</b> on the watch.
            Close Zwift and the trainer’s app (ThinkRider, Tacx Training) first: the trainer and the watch accept one connection at a time.
            <span className="keys"> Keys, on any page: <Kbd k="S" /> start, <Kbd k="L" /> lap, <Kbd k="P" /> pause / resume, <Kbd k="F" /> twice to finish,
            <Kbd k="−" /> <Kbd k="+" /> grade (Trainer control on).</span></p>
        </div>
      </section>
    </section>
  );
}

// Clearing would throw away the ride in progress, so it waits until the ride is finished.
function ClearData({ recording }: { recording: boolean }) {
  const [armed, press] = useArmed(recording);
  return <>
    <div className="inline"><button className={armedCls(armed)} disabled={recording} onClick={() => press(() => post('/clear'))}>
      {armed ? `${PRESS} again to clear` : 'Clear all data'}</button></div>
    <p className="help">{recording ? 'Finish the ride first. Clearing during a ride would throw it away.'
      : WEB ? 'Empties the dashboard: ride, laps, totals and charts. Download the .FIT first if you want to keep the ride.'
      : 'Empties the dashboard: ride, laps, totals and charts. Files already in the ride folder are kept.'}</p>
  </>;
}

function StopLogger() {
  const [armed, press] = useArmed();
  return <>
    <div className="inline"><button className={armedCls(armed)} onClick={() => press(() => post('/quit'))}>
      {armed ? `${PRESS} again to stop` : 'Stop logger'}</button></div>
    <p className="help">Saves a ride in progress, then closes the logger. Start it again with <b>Start X2Max</b>.</p>
  </>;
}
