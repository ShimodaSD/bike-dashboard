// Settings → Voice: spoken cues on or off for this browser, which ones, the voice and its speed.
import type { ReactNode } from 'react';
import { useStored } from '../hooks/stored';
import { PRI, VOICE_DEFAULT, type VoiceSettings } from './cues';
import { pickVoice, say, speechAvailable, useVoices } from './speak';

// An on/off switch like Trainer control's (button role=switch), so settings read the same everywhere.
function Switch({ on, onChange, children, className = '', disabled }: { on: boolean; onChange: (v: boolean) => void; children: ReactNode; className?: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} disabled={disabled} className={`switch ${className}${on ? ' on' : ''}`}
            onClick={() => onChange(!on)}>
      <span className="knob" aria-hidden="true" /><span>{children}</span>
    </button>);
}

export const useVoiceSettings = () => useStored<VoiceSettings>('voice', VOICE_DEFAULT);

const SAMPLE = 'Step 4 of 10. 3 minutes, 280 watts, 95 rpm.';
const CUES: [keyof VoiceSettings, string][] = [
  ['steps', 'Each new step, 30 s warning, halfway'],
  ['countdown', '3, 2, 1 before a target changes and before Start or Resume'],
  ['offTarget', '“Up 20 watts” in place of the beep'],
  ['laps', 'Lap time and power'],
  ['ftp', 'FTP test coaching'],
];

export function VoiceSettingsPanel({ cfg, setCfg }: { cfg: VoiceSettings; setCfg: (v: VoiceSettings) => void }) {
  const voices = useVoices();
  const set = <K extends keyof VoiceSettings>(k: K, v: VoiceSettings[K]) => setCfg({ ...cfg, [k]: v });
  if (!speechAvailable()) return (
    <section className="settings" aria-labelledby="set-voice">
      <h3 id="set-voice">Voice</h3>
      <p className="help">This browser can&apos;t speak. Chrome, Edge and Safari can.</p>
    </section>);
  const auto = pickVoice(voices, '');
  const listed = [...voices].sort((a, b) => Number(b.localService) - Number(a.localService) || a.name.localeCompare(b.name));
  return (
    <section className="settings" aria-labelledby="set-voice">
      <h3 id="set-voice">Voice</h3>
      <div className="field">
        <span className="flabel">Spoken cues</span>
        <div className="inline">
          <Switch on={cfg.on} onChange={v => set('on', v)}>Speak on this device</Switch>
        </div>
        <p className="help">Says the next step, the time left and your laps, so you don&apos;t have to look.
          On this device only: turn it on where the speaker is, not on both the laptop and the phone.</p>
      </div>
      <div className="field">
        <label htmlFor="voice-every">Ride summary</label>
        <div className="inline">
          <select id="voice-every" value={cfg.every} disabled={!cfg.on} onChange={e => set('every', +e.target.value)}>
            <option value={0}>Never</option>
            <option value={5}>Every 5 minutes</option>
            <option value={10}>Every 10 minutes</option>
            <option value={20}>Every 20 minutes</option>
          </select>
        </div>
        <p className="help">Ride time, average power and heart rate.</p>
      </div>
      <div className="field wide" role="group" aria-labelledby="voice-say">
        <span className="flabel" id="voice-say">Say</span>
        <div className="voice-cues">
          {CUES.map(([k, label]) => (
            <Switch key={k} className="row" on={cfg[k] as boolean} disabled={!cfg.on} onChange={v => set(k, v)}>{label}</Switch>))}
        </div>
      </div>
      <div className="field voice-pick">
        <label htmlFor="voice-pick">Voice</label>
        <div className="inline">
          <select id="voice-pick" value={cfg.voice} disabled={!cfg.on} onChange={e => set('voice', e.target.value)}>
            <option value="">Automatic{auto ? ` (${auto.name})` : ''}</option>
            {listed.map(v => <option key={v.voiceURI} value={v.voiceURI}>{v.name} ({v.lang}){v.localService ? '' : ', online'}</option>)}
          </select>
        </div>
      </div>
      <div className="field">
        <label htmlFor="voice-rate">Speed</label>
        <div className="inline voice-rate">
          <input id="voice-rate" type="range" min="0.8" max="1.4" step="0.1" value={cfg.rate} disabled={!cfg.on}
                 onChange={e => set('rate', +e.target.value)} />
          <span>{cfg.rate.toFixed(1)}×</span>
          <button className="quiet" onClick={() => say([{ text: SAMPLE, pri: PRI.ride }], { voice: cfg.voice, rate: cfg.rate })}>Test voice</button>
        </div>
      </div>
    </section>
  );
}
