// The ride's totals under the live numbers: normalized power, distance, calories, TSS...
import { memo, useMemo } from 'react';
import type { RideState, Sample } from '../types/feed';
import { fmtWkg, wkgOf } from '../util/profile';
import { avg3, bestPower, fmtTss, kcalOf, tssOf, type RideStats } from '../util/ride';
import { Tile, r0 } from './tile';

interface StatsProps {
  hist: Sample[]; st: RideStats; ftp: number; kg: number | null; more: boolean; setMore: (v: boolean) => void; mode: RideState;
}
export const Stats = memo(function Stats({ hist, st, ftp, kg, more, setMore, mode }: StatsProps) {
  const done = mode === 'finished';
  const p3 = mode === 'recording' ? avg3(hist) || 0 : st.avgP || 0;
  const IF = st.np ? st.np / ftp : null, tss = tssOf(hist.length, st.np, ftp);
  const best = useMemo(() => {
    if (!done) return null;
    const sec = hist.length >= 1200 ? 1200 : hist.length >= 300 ? 300 : 60;
    return { sec, p: bestPower(hist, sec) };
  }, [done, hist.length]); // eslint-disable-line
  const np = <Tile key="np" label="Normalized power" value={r0(st.np)} unit="W" sub={st.np ? '' : 'after 30 s'} />;
  const avgP = <Tile key="avg" label="Avg power" value={r0(st.avgP)} unit="W" />;
  const maxP = <Tile key="max" label="Max power" value={r0(st.maxP)} unit="W" />;
  const dist = <Tile key="dist" label="Distance" value={(st.dist / 1000).toFixed(2)} unit="km" />;
  // calories burned (kcalOf: ~19 % gross efficiency); the work at the pedals stays below
  const kj = <Tile key="kj" label="Calories" value={Math.round(kcalOf(st.kj))} unit="kcal" sub={`${Math.round(st.kj)} kJ of work`} />;
  const tssT = <Tile key="tss" label="TSS" value={fmtTss(tss)} sub="training stress" />;
  const ifT = <Tile key="if" label="Intensity factor" value={IF ? IF.toFixed(2) : '–'} sub="NP ÷ FTP" />;
  const wkg = <Tile key="wkg" label={done ? 'Avg W/kg' : 'W/kg'} value={fmtWkg(wkgOf(p3, kg))} sub={kg ? `at ${kg} kg` : 'Set weight in Settings'} />;
  const bestT = best && <Tile key="best" label={`Best ${best.sec / 60} min`} value={r0(best.p)} unit="W"
                             sub={best.p ? `${Math.round((best.p / ftp) * 100)}% FTP` : 'ride too short'} />;
  // riding: the running totals; finished: what the ride achieved first
  const [first, rest] = done ? [[np, bestT, tssT, kj], [avgP, maxP, dist, ifT, wkg]]
                             : [[np, avgP, dist, kj], [maxP, ifT, tssT, wkg]];
  return (
    <section className={'stats' + (more ? ' more' : '')}>
      {first}
      {more && rest}
      <button className="quiet more-btn" onClick={() => setMore(!more)} aria-expanded={more}>
        {more ? 'Fewer stats' : 'More stats'}</button>
    </section>
  );
});
