// The big number tiles on Live, and the workout target shown on them.
import type { CSSProperties, ReactNode } from 'react';
import { nz } from '../util/ride';
import type { TileTarget } from '../workout/workout';

export const r0 = (v: number | null | undefined) => (nz(v) ? Math.round(v) : '–');

interface TileProps {
  label: ReactNode; keyColor?: string; value: ReactNode; unit?: string; sub?: ReactNode;
  className?: string; badge?: ReactNode; style?: CSSProperties; children?: ReactNode;
  target?: ReactNode;                               // the workout's target now (TargetChip)
}
export function Tile({ label, keyColor, value, unit, sub, className = '', badge, style, children, target }: TileProps) {
  return (
    <div className={'tile ' + className} style={style}>
      <div className="label">{keyColor && <span className="key" style={{ background: `var(${keyColor})` }} />}{label}{badge}{target}</div>
      <div className="value">{value}{unit && <span className="unit">{unit}</span>}</div>
      {sub !== undefined && <div className="sub">{sub || ' '}</div>}
      {children}
    </div>
  );
}

// The workout's target for a live tile: green when on it, amber with an arrow when off
// (same tolerances as the workout band's beep), plain in a step's first seconds or while paused.
const TARGET_TXT: Record<TileTarget['state'], string> = { low: 'below target', high: 'above target', ok: 'on target', wait: '' };
export function TargetChip({ t, digits = 0, extra }: { t?: TileTarget; digits?: number; extra?: string }) {
  if (!t && !extra) return null;
  const state = t?.state ?? 'wait';
  return (
    <span className={'tgt ' + state} title={TARGET_TXT[state] || undefined}>
      {state === 'low' ? '↑ ' : state === 'high' ? '↓ ' : ''}<span className="tw">Target </span>
      {t && <><b>{t.v.toFixed(digits)}</b> {t.unit}</>}{t && extra ? ' · ' : ''}{extra}
      {TARGET_TXT[state] && <span className="sr-only">, {TARGET_TXT[state]}</span>}
    </span>);
}

// A tile whose workout target is missed gets an amber frame, readable from the bike.
export const offCls = (t?: TileTarget) => (t && (t.state === 'low' || t.state === 'high') ? ' off' : '');
