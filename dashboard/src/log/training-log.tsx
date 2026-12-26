// Training log on the Past rides page: today's fitness, fatigue and form, the last 90 days, the
// efficiency trend, the power curve, and which FTP older rides are measured against. The numbers
// come from load.ts and efficiency.ts.
import { useState } from 'react';
import type { EfTrend } from './efficiency';
import { Efficiency } from './efficiency-chart';
import { LoadChart } from './load-chart';
import { formWords, ftpHint, type CurvePoint, type Day, type FtpSource } from './load';

const r0 = (v: number) => Math.round(v);
const signed = (v: number) => (r0(v) > 0 ? `+${r0(v)}` : r0(v) < 0 ? `−${Math.abs(r0(v))}` : '0');
const fmtShort = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

// Fitness, fatigue and form on one day, and what the form means. Also on the Plan page.
export function TodayNumbers({ day }: { day: Day | undefined }) {
  const words = day ? formWords(day.form, day.fitness) : formWords(0, 0);
  return (
    <div className={'tl-today ' + words.band}>
      <dl>
        <div><dt>Fitness</dt><dd>{day ? r0(day.fitness) : '–'}</dd></div>
        <div><dt>Fatigue</dt><dd>{day ? r0(day.fatigue) : '–'}</dd></div>
        <div><dt>Form</dt><dd>{day ? signed(day.form) : '–'}</dd></div>
      </dl>
      <p className="tl-words">{words.text}</p>
    </div>
  );
}

export interface TrainingLogProps {
  days: Day[]; efficiency: EfTrend; curve: CurvePoint[]; ftp: number; setFtp: (v: number) => void;
  src: FtpSource; setSrc: (v: FtpSource) => void; estimated: number;
  note?: string | null;                            // Garmin couldn't be read, etc.
}

export function TrainingLog({ days, efficiency, curve, ftp, setFtp, src, setSrc, estimated, note }: TrainingLogProps) {
  const today = days[days.length - 1];
  const words = today ? formWords(today.form, today.fitness) : formWords(0, 0);
  const hint = ftpHint(curve, ftp);
  const anyCurve = curve.some(p => p.best);
  return (
    <section className="panel tlog" aria-labelledby="tlog-h">
      <h3 id="tlog-h">Training log</h3>
      <TodayNumbers day={today} />
      {words.band !== 'none' && <LoadChart days={days} />}
      <p className="help">Fitness is your training load over about six weeks, fatigue over the last week, and form is
        yesterday&apos;s fitness minus fatigue. Load counts every ride here and on Garmin: from power and FTP, else heart rate.</p>
      {note && <p className="note">{note}</p>}

      <Efficiency trend={efficiency} />

      <h4>Power curve</h4>
      {anyCurve ? <>
        <ol className="tl-curve">
          {curve.map(p => <li key={p.secs}>
            <span className="tc-label">{p.label}</span>
            <span className="tc-now">{p.recent ? <><b>{p.recent.w}</b> W</> : '–'}</span>
            <span className="tc-best">{p.best ? <>best {p.best.w} W<small>{fmtShort(p.best.day)}</small></> : 'no ride that long'}</span>
          </li>)}
        </ol>
        <p className="help">Your best average power over each time, in the last 6 weeks (big) and on any ride recorded here.</p>
        {hint && <p className="tl-hint" role="status"><span>Your best 20 minutes lately says your FTP is about <b>{hint} W</b>, more than the {ftp} W set.</span>
          <button className="primary" onClick={() => setFtp(hint)}>Use {hint} W</button></p>}
      </> : <p className="help">Ride with power for 5 minutes or more and your best efforts show up here.</p>}

      <FtpSourceField src={src} setSrc={setSrc} ftp={ftp} estimated={estimated} />
    </section>
  );
}

// Which FTP rides recorded before it was saved with them are measured against.
function FtpSourceField({ src, setSrc, ftp, estimated }: { src: FtpSource; setSrc: (v: FtpSource) => void; ftp: number; estimated: number }) {
  const [draft, setDraft] = useState(src.mode === 'fixed' ? String(src.w) : String(ftp));
  const [err, setErr] = useState(false);
  const commit = () => {
    const v = Math.round(+draft);
    if (v >= 50 && v <= 600) { setSrc({ mode: 'fixed', w: v }); setErr(false); } else setErr(true);
  };
  return (
    <div className="tl-ftp">
      <label htmlFor="tl-ftp-src">FTP for older rides</label>
      <div className="inline">
        <select id="tl-ftp-src" value={src.mode}
                onChange={e => (e.target.value === 'tests' ? setSrc({ mode: 'tests' }) : commit())}>
          <option value="tests">From my FTP test history</option>
          <option value="fixed">One I choose</option>
        </select>
        {src.mode === 'fixed' && <><input type="number" inputMode="numeric" min="50" max="600" aria-label="FTP for older rides, watts"
          value={draft} aria-invalid={err} onChange={e => { setDraft(e.target.value); setErr(false); }} onBlur={commit}
          onKeyDown={e => e.key === 'Enter' && e.currentTarget.blur()} /> W</>}
      </div>
      <p className={'help' + (err ? ' err' : '')}>{err ? 'FTP must be between 50 and 600 W.'
        : src.mode === 'tests' ? <>New rides keep the FTP they were ridden with. Older ones use the FTP test result in effect that day,
          or today&apos;s FTP when there was none yet{estimated ? <> ({estimated} {estimated === 1 ? 'ride is' : 'rides are'} marked <b>est.</b>)</> : null}.</>
        : 'New rides keep the FTP they were ridden with. Older ones use this FTP.'}</p>
    </div>
  );
}
