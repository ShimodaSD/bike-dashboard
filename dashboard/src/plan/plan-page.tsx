// Plan page (#plan): ask Claude for today's training, or the rest of this week's, from the training log and
// Garmin's sleep and HRV (logger/coach.py). Nothing is sent until the rider presses the button. Each session
// comes back as a workout: Use loads it for the next ride, Save puts it with the saved workouts on Training.
// The logger holds the API key, so the website build has no such page (hooks/route.ts).
import { useMemo, useRef, useState, type FormEvent } from 'react';
import { Preview } from '../builder/builder';
import { toWorkout, type SavedWorkout } from '../builder/blocks';
import { useLoad } from '../hooks/load';
import { useStored } from '../hooks/stored';
import { readLog } from '../log/context';
import { dayOf, loadByDay } from '../log/load';
import { TodayNumbers } from '../log/training-log';
import { PageHead } from '../nav/nav';
import type { CoachStatus, PlanAnswer, PlanDay, PlanEffort } from '../types/coach';
import type { Workout } from '../types/workout';
import { askPlan, useAsk } from './ask';
import { GOALS, MINUTES, NOTE_MAX, PLAN_DEFAULT, blockWords, daysOf, fmtLong, sessionOf, weekdayOf,
  type Goal, type PlanPrefs, type Rider, type SavedPlan, type Session } from './plan';

const READY: Record<PlanAnswer['readiness'], string> = {
  rest: 'Rest today', easy: 'Take it easy today', normal: 'Ready to train', hard: 'Ready for a hard one' };
const EFFORT: Record<PlanEffort, string> = { rest: 'Rest', easy: 'Easy', moderate: 'Moderate', hard: 'Hard' };

const LIST = new Intl.ListFormat('en-GB');                             // "a, b and c"
const at = (day: string) => new Date(`${day}T12:00:00`);
const weekday = (day: string, weekdayStyle: 'short' | 'long') => at(day).toLocaleDateString(undefined, { weekday: weekdayStyle });
const dayName = (day: string) => at(day).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' });
const shortDay = (day: string) => at(day).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

export interface PlanPageProps { coach: CoachStatus | undefined; rider: Rider; setWo: (wo: Workout | null) => void }

export function PlanPage({ coach, rider, setWo }: PlanPageProps) {
  const [plan] = useStored<SavedPlan | null>('trainingPlan', null);
  const planRef = useRef<HTMLHeadingElement>(null);
  const today = dayOf(new Date());
  const show = () => requestAnimationFrame(() => {
    planRef.current?.focus({ preventScroll: true });
    planRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  });
  return (
    <section className="page" aria-labelledby="plan-h">
      <PageHead id="plan-h" title="Plan">Ask Claude for today&apos;s training or the rest of this week, from your training load, sleep and HRV.</PageHead>
      <Health coach={coach} today={today} />
      {plan && <PlanCard key={plan.id} plan={plan} today={today} ftp={rider.ftp} garmin={!!coach?.garmin} setWo={setWo} headRef={planRef} />}
      <AskForm coach={coach} rider={rider} today={today} again={!!plan} onPlan={show} />
    </section>
  );
}

// Fitness, fatigue and form today: what the plan starts from.
function Health({ coach, today }: { coach: CoachStatus | undefined; today: string }) {
  const garmin = !!coach?.garmin;
  const log = useLoad(coach ? `log ${garmin} ${today}` : null, () => readLog(garmin));
  const list = log.state === 'done' ? log.data?.list : undefined;
  const day = useMemo(() => (list ? loadByDay(list, today, 1)[0] : undefined), [list, today]);
  return (
    <section className="panel plan-health" aria-labelledby="plan-today">
      <h3 id="plan-today">Where you are today</h3>
      {log.state === 'loading' || log.state === 'off' ? <p className="help" role="status">Reading your rides…</p>
        : !list ? <p className="note err" role="alert">Your training log couldn&apos;t be read. A plan made now won&apos;t know your recent rides.</p>
        : <TodayNumbers day={day} />}
      {coach && <p className="help">{garmin ? 'Your sleep, HRV and other sports from Garmin are added when you ask.'
        : <>Without Garmin a plan can&apos;t see your sleep and HRV. Add <code>GARMIN_API_KEY</code> to the <code>.env</code> file and restart the logger.</>}</p>}
    </section>
  );
}

function AskForm({ coach, rider, today, again, onPlan }: {
  coach: CoachStatus | undefined; rider: Rider; today: string; again: boolean; onPlan: () => void;
}) {
  const [prefs, setPrefs] = useStored<PlanPrefs>('planPrefs', PLAN_DEFAULT);
  const [note, setNote] = useStored('planNote', '');
  const [ftpSet] = useStored<number | null>('ftp', null);
  const [noDay, setNoDay] = useState(false);
  const ask = useAsk();
  const asking = ask.state === 'asking';
  const set = (p: Partial<PlanPrefs>) => { setPrefs({ ...prefs, ...p }); setNoDay(false); };

  if (coach && !coach.claude) return (
    <section className="settings" aria-labelledby="plan-ask">
      <h3 id="plan-ask">Ask for a plan</h3>
      <p className="field wide help">Plans are written by Claude. Add <code>ANTHROPIC_API_KEY</code> to the <code>.env</code> file
        and restart the logger to use this page.</p>
    </section>
  );

  const week = daysOf('week', today);
  const toggle = (d: number) => set({ rideDays: prefs.rideDays.includes(d) ? prefs.rideDays.filter(x => x !== d) : [...prefs.rideDays, d].sort() });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (prefs.scope === 'week' && !week.some(d => prefs.rideDays.includes(weekdayOf(d)))) return setNoDay(true);
    void askPlan(prefs, note, rider, !!coach?.garmin).then(ok => { if (ok) onPlan(); });
  };
  const sends = coach?.garmin ? 'your training log, FTP, weight, heart-rate zones and what you typed here, with your Garmin activities, sleep and HRV,'
    : 'your training log, FTP, weight, heart-rate zones and what you typed here';
  return (
    <form className="settings plan-form" aria-labelledby="plan-ask" onSubmit={submit}>
      <h3 id="plan-ask">{again ? 'Ask for a new plan' : 'Ask for a plan'}</h3>
      <div className="field wide">
        <span className="flabel" id="plan-scope">Plan for</span>
        <div className="seg" role="group" aria-labelledby="plan-scope">
          {(['day', 'week'] as const).map(s => (
            <button key={s} type="button" className={prefs.scope === s ? 'on' : ''} aria-pressed={prefs.scope === s} onClick={() => set({ scope: s })}>
              {s === 'day' ? 'Today' : 'This week'}</button>))}
        </div>
        {prefs.scope === 'week' && <p className="help">{week.length === 1 ? 'The week ends today, so this plans today only.'
          : 'From today to Sunday. What you already rode this week counts.'}</p>}
      </div>
      {prefs.scope === 'week' && <fieldset className="field wide plan-days" aria-describedby={noDay ? 'plan-noday' : undefined}>
        <legend className="flabel">Days you can ride</legend>
        <div className="inline">
          {week.map(d => { const n = weekdayOf(d); return (
            <label key={d} className="plan-day"><input type="checkbox" checked={prefs.rideDays.includes(n)} onChange={() => toggle(n)} />
              <span aria-hidden="true">{weekday(d, 'short')}</span><span className="sr-only">{weekday(d, 'long')}</span></label>); })}
        </div>
        {noDay && <p className="help err" id="plan-noday" role="alert">Pick at least one day you can ride.</p>}
      </fieldset>}
      <div className="field">
        <label htmlFor="plan-min">Time per ride, at most</label>
        <select id="plan-min" value={prefs.minutes} onChange={e => set({ minutes: Number(e.target.value) })}>
          {MINUTES.map(m => <option key={m} value={m}>{fmtLong(m * 60)}</option>)}
        </select>
      </div>
      <div className="field">
        <label htmlFor="plan-goal">Goal</label>
        <select id="plan-goal" value={prefs.goal} onChange={e => set({ goal: e.target.value as Goal })}>
          {Object.entries(GOALS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </select>
      </div>
      <div className="field wide">
        <label htmlFor="plan-note">How you feel, or anything to plan around <small>optional</small></label>
        <textarea id="plan-note" rows={2} maxLength={NOTE_MAX} value={note} placeholder="Heavy legs from yesterday. Long ride outside on Sunday."
                  onChange={e => setNote(e.target.value)} />
      </div>
      {ftpSet == null && <p className="field wide help">Your FTP is still the default {rider.ftp} W, and every target is a share of it.
        Set yours in <a href="#settings">Settings</a>, or do the FTP test on <a href="#train">Training</a> first.</p>}
      <div className="field wide plan-go">
        <button type="submit" className="primary" disabled={asking || !coach} aria-busy={asking}>
          {asking ? 'Claude is planning…' : ask.state === 'error' ? 'Try again' : prefs.scope === 'day' ? 'Plan today' : 'Plan this week'}</button>
        <span className="help">{asking ? 'This can take a minute or two. You can look at other pages meanwhile.'
          : `Sends ${sends} to Anthropic. Nothing else leaves this computer.`}</span>
        <p className="sr-only" role="status">{asking ? 'Claude is planning.' : ask.state === 'done' ? 'Your plan is ready.' : ''}</p>
        {ask.state === 'error' && <p className="note err" role="alert">{ask.msg}</p>}
      </div>
    </form>
  );
}

function PlanCard({ plan, today, ftp, garmin, setWo, headRef }: {
  plan: SavedPlan; today: string; ftp: number; garmin: boolean; setWo: (wo: Workout | null) => void; headRef: React.Ref<HTMLHeadingElement>;
}) {
  const { answer } = plan;
  const sessions = useMemo(() => new Map(answer.days.map(d => [d.date, sessionOf(d)])), [answer]);
  const [used, setUsed] = useState<string | null>(null);              // the day whose session was loaded from here
  const ridden = [...sessions.values()].filter((s): s is Session => !!s && !s.problem);
  const first = plan.days[0], last = plan.days[plan.days.length - 1];
  const title = first === last ? (first === today ? 'Today' : dayName(first)) : `${shortDay(first)} to ${shortDay(last)}`;
  const { activities, sleep, hrv } = plan.used;
  const from = [plan.log && 'your training log', activities > 0 && `${activities} Garmin ${activities === 1 ? 'activity' : 'activities'}`,
                sleep > 0 && 'sleep', hrv > 0 && 'HRV'].filter((x): x is string => !!x);
  return (
    <section className="panel plan-card" aria-labelledby="plan-title">
      <h3 id="plan-title" ref={headRef} tabIndex={-1}>Your plan: {title}</h3>
      {last < today && <p className="note">This plan is over. Ask for a new one below.</p>}
      <div className="plan-head">
        {first === today && <span className={'plan-ready ' + answer.readiness}>{READY[answer.readiness]}</span>}
        <p className="plan-headline">{answer.headline}</p>
      </div>
      <p className="plan-text">{answer.health}</p>
      {plan.days.length > 1 && ridden.length > 0 && <p className="plan-sum">
        {ridden.length} {ridden.length === 1 ? 'ride' : 'rides'} · {fmtLong(ridden.reduce((t, s) => t + s.secs, 0))} · load about {ridden.reduce((t, s) => t + s.load, 0)}</p>}
      <ol className="plan-list">
        {plan.days.map(date => {
          const d = answer.days.find(x => x.date === date);
          return <DayCard key={date} date={date} d={d} session={sessions.get(date) ?? null} planId={plan.id} today={today} ftp={ftp} loaded={used === date}
                          onUse={s => { setWo(toWorkout(s.draft)); setUsed(date); }} />;
        })}
      </ol>
      <p className="plan-text">{answer.advice}</p>
      <p className="help">Written by Claude on {dayName(dayOf(new Date(plan.at)))}{from.length ? ` from ${LIST.format(from)}` : ''}.
        {!plan.log && ' Your training log couldn’t be read, so it isn’t in this plan.'}
        {garmin && plan.garminNote && ` Garmin: ${plan.garminNote}`} It can be wrong and is not medical advice: go by how you feel.</p>
    </section>
  );
}

interface DayCardProps {
  date: string; d: PlanDay | undefined; session: Session | null; planId: string; today: string; ftp: number; loaded: boolean; onUse: (s: Session) => void;
}
function DayCard({ date, d, session, planId, today, ftp, loaded, onUse }: DayCardProps) {
  const [saved, setSaved] = useStored<SavedWorkout[]>('savedWorkouts', []);
  const id = `${planId}-${date}`, isSaved = saved.some(w => w.id === id);
  const ok = session && !session.problem;
  return (
    <li className={'plan-item' + (date === today ? ' today' : date < today ? ' past' : '')}>
      <div className="plan-when"><b>{date === today ? 'Today' : weekday(date, 'long')}</b> <span>{shortDay(date)}</span></div>
      {!d ? <p className="plan-text">Claude left this day out. Ask again if you want to ride.</p> : <>
        <div className="plan-name">
          <h4>{d.name}</h4>
          <span className={'plan-effort ' + d.effort}>{EFFORT[d.effort]}</span>
          {ok && <span className="plan-nums">{fmtLong(session.secs)} · load about {session.load}</span>}
        </div>
        <p className="plan-text">{d.why}</p>
        {session?.problem && <p className="note err">This session can&apos;t be loaded: {session.problem} Ask for a new plan.</p>}
        {ok && <>
          <Preview draft={session.draft} ftp={ftp} ok />
          <ul className="plan-steps">{session.draft.blocks.map(x => <li key={x.id}>{blockWords(x, ftp)}</li>)}</ul>
          {date >= today && <div className="plan-act">
            <button className={date === today ? 'primary' : ''} onClick={() => onUse(session)} aria-label={`Use ${d.name}`}>Use this workout</button>
            <button className="quiet" disabled={isSaved} aria-label={isSaved ? `${d.name} is saved` : `Save ${d.name}`}
                    onClick={() => setSaved(cur => [{ id, draft: session.draft, saved: Date.now() }, ...cur])}>{isSaved ? 'Saved' : 'Save for later'}</button>
            <span className="help" role="status">{loaded ? <>Loaded. It starts when you press Start. <a href="#">Go to Live</a></>
              : isSaved ? <>In <a href="#train">Training</a> under Saved workouts, where you can edit it.</> : null}</span>
          </div>}
        </>}
      </>}
    </li>
  );
}
