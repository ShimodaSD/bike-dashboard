// Workout builder (Training page): plan a workout in the browser when there is no .zwo / .erg /
// .mrc file. Pick a starting point, change the blocks, then Use it (it becomes the loaded workout,
// through the same setWo a file uses), Save it for later, or Export a .zwo for Zwift and others.
// The draft and the saved workouts stay in this browser (localStorage, hooks/stored.ts), so they
// work the same with the logger or in the browser-only version.
import { useState } from 'react';
import { useArmed } from '../hooks/hooks';
import { useStored } from '../hooks/stored';
import type { Segment, Workout } from '../types/workout';
import {
  KIND_NAME, KINDS, TEMPLATES, blockProblem, blockTime, convertUnit, draftFrom, draftProblem, draftTime, newBlock, newId,
  UNITS, isPower, toWorkout, toZwo, zwoFileName, type Block, type BlockKind, type Draft, type TargetUnit, type SavedWorkout,
} from './blocks';

const fmt = (s: number) => {
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
};
const numOrNull = (v: string) => (v.trim() === '' || !Number.isFinite(Number(v)) ? null : Number(v));

// The open editor: the draft and, once saved, which saved workout it updates.
interface Editing { draft: Draft; savedId: string | null }

export interface BuilderProps { ftp: number; setWo: (wo: Workout | null) => void }

export function WorkoutBuilder({ ftp, setWo }: BuilderProps) {
  const [editing, setEditing] = useStored<Editing | null>('workoutDraft', null);
  const [saved, setSaved] = useStored<SavedWorkout[]>('savedWorkouts', []);
  const [msg, setMsg] = useState<string | null>(null);

  const open = (draft: Draft, savedId: string | null = null) => { setEditing({ draft, savedId }); setMsg(null); };
  const use = (d: Draft) => { setWo(toWorkout(d)); setMsg(`${d.name.trim() || 'My workout'} is loaded. It starts when you press Start.`); };
  const remove = (id: string) => {
    setSaved(cur => cur.filter(w => w.id !== id));
    if (editing?.savedId === id) setEditing({ ...editing, savedId: null });
  };

  return <>
    {editing
      ? <Editor ftp={ftp} editing={editing} msg={msg}
                onChange={draft => { setEditing({ ...editing, draft }); setMsg(null); }}
                onSave={andUse => {
                  const id = editing.savedId ?? newId();
                  const entry: SavedWorkout = { id, draft: editing.draft, saved: Date.now() };
                  setSaved(cur => (cur.some(w => w.id === id) ? cur.map(w => (w.id === id ? entry : w)) : [entry, ...cur]));
                  setEditing({ ...editing, savedId: id });
                  if (andUse) use(editing.draft);
                  else setMsg('Saved. Find it under Saved workouts.');
                }}
                onClose={() => { setEditing(null); setMsg(null); }} />
      : <div className="bl-start">
          <p className="help">No file? Plan the workout here. Pick a starting point and change the blocks to suit you.</p>
          <div className="bl-templates">
            {TEMPLATES.map(t => (
              <button key={t.key} className="bl-template" onClick={() => open(draftFrom(t, 'pct', ftp))}>
                <b>{t.name}</b><small>{t.about}</small>
              </button>))}
          </div>
          {msg && <p className="help" role="status">{msg}</p>}
        </div>}
    {saved.length > 0 && <div className="bl-saved">
      <span className="flabel">Saved workouts</span>
      <ul>
        {saved.map(w => <SavedRow key={w.id} w={w} editing={editing?.savedId === w.id}
                                  onUse={() => use(w.draft)} onEdit={() => open(w.draft, w.id)} onDelete={() => remove(w.id)} />)}
      </ul>
    </div>}
  </>;
}

function SavedRow({ w, editing, onUse, onEdit, onDelete }: { w: SavedWorkout; editing: boolean; onUse: () => void; onEdit: () => void; onDelete: () => void }) {
  const [armed, press] = useArmed(w.id);
  const bad = draftProblem(w.draft);
  return (
    <li>
      <span className="bl-saved-name"><b>{w.draft.name || 'My workout'}</b> · {fmt(draftTime(w.draft))}{editing ? ' · editing' : ''}</span>
      <span className="bl-saved-act">
        <button onClick={onUse} disabled={!!bad} aria-label={`Use ${w.draft.name}`}>Use</button>
        <button className="quiet" onClick={onEdit} aria-label={`Edit ${w.draft.name}`}>Edit</button>
        <button className={'quiet' + (armed ? ' armed' : '')} onClick={() => press(onDelete)} aria-label={armed ? `Confirm delete ${w.draft.name}` : `Delete ${w.draft.name}`}>
          {armed ? 'Confirm' : 'Delete'}</button>
      </span>
    </li>
  );
}

interface EditorProps {
  ftp: number; editing: Editing; msg: string | null;
  onChange: (d: Draft) => void; onSave: (andUse: boolean) => void; onClose: () => void;
}
function Editor({ ftp, editing: { draft }, msg, onChange, onSave, onClose }: EditorProps) {
  const problem = draftProblem(draft);
  const setBlock = (i: number, x: Block) => onChange({ ...draft, blocks: draft.blocks.map((y, j) => (j === i ? x : y)) });
  const move = (i: number, by: -1 | 1) => {
    const blocks = draft.blocks.slice();
    [blocks[i], blocks[i + by]] = [blocks[i + by], blocks[i]];
    onChange({ ...draft, blocks });
  };
  const add = (kind: BlockKind) => {
    const blocks = draft.blocks.slice(), x = newBlock(kind, draft.unit, ftp);
    const cd = blocks.length && blocks[blocks.length - 1].kind === 'cooldown' && kind !== 'cooldown';
    blocks.splice(cd ? blocks.length - 1 : blocks.length, 0, x);          // keep the cool-down last
    onChange({ ...draft, blocks });
  };
  const exportZwo = () => {
    const url = URL.createObjectURL(new Blob([toZwo(draft, ftp)], { type: 'application/xml' }));
    const a = document.createElement('a');
    a.href = url; a.download = zwoFileName(draft); a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="bl-editor">
      <div className="bl-top">
        <div>
          <label htmlFor="bl-name">Name</label>
          <input id="bl-name" className="bl-name" value={draft.name} maxLength={80} onChange={e => onChange({ ...draft, name: e.target.value })} />
        </div>
        <div>
          <span className="flabel" id="bl-unit">Target</span>
          <div className="seg" role="group" aria-labelledby="bl-unit">
            {(['pct', 'w', 'bpm', 'kmh'] as TargetUnit[]).map(u => (
              <button key={u} className={draft.unit === u ? 'on' : ''} aria-pressed={draft.unit === u}
                      onClick={() => onChange(convertUnit(draft, u, ftp))}>{UNITS[u].label}</button>))}
          </div>
        </div>
      </div>
      <p className="help">{draft.unit === 'pct'
        ? <>Power that follows your FTP ({ftp} W, set in Settings). 100 % is the power you could hold for about an hour.</>
        : draft.unit === 'w' ? <>Fixed watts. Switching back to % FTP converts them at your FTP ({ftp} W).</>
        : draft.unit === 'bpm' ? <>Heart rate in bpm: ride to keep it there (±5 bpm). Needs a heart-rate strap or watch. A warm-up or cool-down climbs in steps of about a minute.</>
        : <>Speed in km/h: ride to keep it there (±2 km/h). A warm-up or cool-down climbs in steps of about a minute.</>}</p>

      <Preview draft={draft} ftp={ftp} ok={!problem} />

      <ol className="bl-blocks">
        {draft.blocks.map((x, i) => (
          <BlockRow key={x.id} x={x} n={i + 1} unit={draft.unit} ftp={ftp}
                    onChange={y => setBlock(i, y)}
                    onUp={i > 0 ? () => move(i, -1) : undefined}
                    onDown={i < draft.blocks.length - 1 ? () => move(i, 1) : undefined}
                    onRemove={() => onChange({ ...draft, blocks: draft.blocks.filter((_, j) => j !== i) })} />))}
      </ol>

      <div className="bl-add" role="group" aria-label="Add a block">
        {KINDS.map(k => <button key={k} className="quiet" onClick={() => add(k)}>+ {KIND_NAME[k]}</button>)}
      </div>

      <div className="bl-actions">
        <button className="primary" disabled={!!problem} onClick={() => onSave(true)}>Use this workout</button>
        <button disabled={!!problem} onClick={() => onSave(false)}>Save</button>
        <button className="quiet" disabled={!!problem} onClick={exportZwo}>Export .zwo</button>
        <button className="quiet" onClick={onClose}>Close</button>
      </div>
      <p className={'help' + (problem ? ' err' : '')} role="status">
        {problem || msg || <>Total {fmt(draftTime(draft))}. <b>Use this workout</b> loads it above and saves it here. <b>Export .zwo</b> makes a file for Zwift and other apps.</>}
      </p>
    </div>
  );
}

// The shape of the workout: one bar per step, as high as its power. Also on the Plan page.
export function Preview({ draft, ftp, ok }: { draft: Draft; ftp: number; ok: boolean }) {
  const valid = { ...draft, blocks: draft.blocks.filter(x => !blockProblem(x, draft.unit)) };
  const wo = toWorkout(valid);
  if (!wo.total) return null;
  const power = isPower(draft.unit);
  // a step's target at its start and end: watts, bpm or km/h
  const w = (s: Segment): [number | null, number | null] => {
    if (!power) { const v = (draft.unit === 'bpm' ? s.hr : s.spd) ?? null; return [v, v]; }
    const f = (p: number | null) => (p == null ? null : draft.unit === 'pct' ? p * ftp : p);
    return [f(s.lo), f(s.hi)];
  };
  const max = Math.max(...wo.segs.flatMap(s => w(s).map(v => v ?? 0)), power ? ftp * 1.2 : 1) * (power ? 1 : 1.1);
  let t = 0;
  return (
    <div className="bl-preview">
      <svg viewBox={`0 0 ${wo.total} 100`} preserveAspectRatio="none" role="img"
           aria-label={`Workout shape, ${fmt(wo.total)}${ok ? '' : ' (blocks with a problem left out)'}`}>
        {power && <line x1="0" x2={wo.total} y1={100 - (ftp / max) * 100} y2={100 - (ftp / max) * 100} vectorEffect="non-scaling-stroke" />}
        {wo.segs.map((s, i) => {
          const [a, b] = w(s);
          const y0 = 100 - ((a ?? max * 0.4) / max) * 100, y1 = 100 - ((b ?? max * 0.4) / max) * 100;
          const zone = a == null ? 'free' : !power ? draft.unit : `z${zoneOf(Math.max(a, b ?? a) / ftp)}`;
          const p = <polygon key={i} className={zone} points={`${t},100 ${t},${y0} ${t + s.dur},${y1} ${t + s.dur},100`} />;
          t += s.dur;
          return p;
        })}
      </svg>
      <span className="bl-total">{fmt(wo.total)}{power ? ' · dashed line = FTP' : ''}</span>
    </div>
  );
}
// Coggan power zones by share of FTP, for the preview's colours.
const zoneOf = (r: number) => (r < 0.56 ? 1 : r < 0.76 ? 2 : r < 0.91 ? 3 : r < 1.06 ? 4 : r < 1.21 ? 5 : 6);

interface BlockRowProps {
  x: Block; n: number; unit: TargetUnit; ftp: number;
  onChange: (x: Block) => void; onUp?: () => void; onDown?: () => void; onRemove: () => void;
}
function BlockRow({ x, n, unit, ftp, onChange, onUp, onDown, onRemove }: BlockRowProps) {
  const name = `${KIND_NAME[x.kind]} (block ${n})`;
  const set = (p: Partial<Block>) => onChange({ ...x, ...p });
  const problem = blockProblem(x, unit);
  const id = (f: string) => `bl-${x.id}-${f}`;
  const power = (f: 'from' | 'to' | 'onP' | 'offP', label: string) => (
    <PowerField id={id(f)} label={fieldLabel(label, unit)} aria={`${fieldLabel(label, unit)}, ${name}`} v={x[f]} unit={unit} ftp={ftp} onChange={v => set({ [f]: v })} />
  );
  const time = (f: 'dur' | 'onDur' | 'offDur', label: string) => (
    <TimeField id={id(f)} label={label} aria={`${label}, ${name}`} s={x[f]} onChange={s => set({ [f]: s })} />
  );
  return (
    <li className={`bl-block bl-${x.kind}`} aria-label={name}>
      <div className="bl-head">
        <span className="bl-kind">{n}. {KIND_NAME[x.kind]}</span>
        <span className="bl-time">{fmt(blockTime(x))}</span>
        <span className="bl-move">
          <button className="quiet" onClick={onUp} disabled={!onUp} aria-label={`Move ${name} up`}>↑</button>
          <button className="quiet" onClick={onDown} disabled={!onDown} aria-label={`Move ${name} down`}>↓</button>
          <button className="quiet" onClick={onRemove} aria-label={`Remove ${name}`}>Remove</button>
        </span>
      </div>
      <div className="bl-fields">
        {x.kind === 'intervals' ? <>
          <div className="bl-field">
            <label htmlFor={id('reps')}>Repeats</label>
            <input id={id('reps')} type="number" inputMode="numeric" min={1} max={50} value={x.reps ?? ''}
                   aria-label={`Repeats, ${name}`} onChange={e => set({ reps: numOrNull(e.target.value) })} />
          </div>
          {time('onDur', 'Effort time')}{power('onP', 'Effort')}
          {time('offDur', 'Rest time')}{x.offDur > 0 && power('offP', 'Rest')}
        </> : <>
          {time('dur', 'Time')}
          {(x.kind === 'warmup' || x.kind === 'cooldown') && <>{power('from', 'From')}{power('to', 'To')}</>}
          {(x.kind === 'steady' || x.kind === 'recovery') && power('from', '')}
        </>}
        <div className="bl-field">
          <label htmlFor={id('cad')}>Cadence <small>optional</small></label>
          <span className="bl-unit">
            <input id={id('cad')} type="number" inputMode="numeric" min={30} max={200} value={x.cad ?? ''} placeholder="–"
                   aria-label={`Cadence, ${name}`} onChange={e => set({ cad: numOrNull(e.target.value) })} />rpm</span>
        </div>
      </div>
      {problem && <p className="help err">{problem}</p>}
    </li>
  );
}

// "Effort power", "Rest heart rate", "Speed", "From" (ramps keep their short labels).
const fieldLabel = (label: string, unit: TargetUnit) => {
  const what = UNITS[unit].what;
  return label === 'From' || label === 'To' ? label : label ? `${label} ${what}` : what[0].toUpperCase() + what.slice(1);
};

function PowerField({ id, label, aria, v, unit, ftp, onChange }: {
  id: string; label: string; aria: string; v: number | null; unit: TargetUnit; ftp: number; onChange: (v: number | null) => void;
}) {
  return (
    <div className="bl-field">
      <label htmlFor={id}>{label}</label>
      <span className="bl-unit">
        <input id={id} type="number" inputMode="numeric" min={UNITS[unit].min} max={UNITS[unit].max} value={v ?? ''}
               aria-label={aria} onChange={e => onChange(numOrNull(e.target.value))} />
        {unit === 'pct' ? <>% <small>{v != null ? `${Math.round((v / 100) * ftp)} W` : ''}</small></> : UNITS[unit].suffix}
      </span>
    </div>
  );
}

// Minutes and seconds, so a 30 s sprint and a 20 min block are both easy to type.
function TimeField({ id, label, aria, s, onChange }: { id: string; label: string; aria: string; s: number; onChange: (s: number) => void }) {
  const m = Math.floor(s / 60), sec = s % 60;
  const num = (v: string) => Math.max(0, Math.floor(numOrNull(v) ?? 0));
  return (
    <div className="bl-field">
      <label htmlFor={id}>{label}</label>
      <span className="bl-unit">
        <input id={id} type="number" inputMode="numeric" min={0} max={360} value={m} aria-label={`${aria}, minutes`}
               onChange={e => onChange(num(e.target.value) * 60 + sec)} />min
        <input type="number" inputMode="numeric" min={0} max={59} step={5} value={sec} aria-label={`${aria}, seconds`}
               onChange={e => onChange(m * 60 + Math.min(59, num(e.target.value)))} />s
      </span>
    </div>
  );
}
