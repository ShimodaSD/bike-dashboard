import { useCallback } from 'react';
import { Kbd } from '../ui/controls';

// The countdown between pressing Start (or Resume) and the ride starting: a modal dialog with the seconds
// left, so the rider sees it from the saddle. Esc, Cancel or S (P when resuming) stops it. The number is keyed by the
// second, so its pop animation plays again each second. onGone (stable): the dialog left the page.
const openModal = (d: HTMLDialogElement | null) => {
  if (!d || d.open) return;
  if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', '');
};
export function StartCountdown({ left, what, onCancel, onGone }: { left: number; what: string; onCancel: () => void; onGone: () => void }) {
  const ref = useCallback((d: HTMLDialogElement | null) => { openModal(d); return onGone; }, [onGone]);
  return (
    <dialog className="countdown" ref={ref} aria-labelledby="countdown-h"
            onCancel={e => { e.preventDefault(); onCancel(); }}>
      <p id="countdown-h" className="cd-what">{what}</p>
      <p className="cd-n" role="timer" aria-live="assertive" aria-atomic="true">
        <span key={left}>{left}</span><span className="sr-only"> {left === 1 ? 'second' : 'seconds'}</span></p>
      <button className="cd-cancel" onClick={onCancel} autoFocus>Cancel <Kbd k="Esc" /></button>
    </dialog>);
}
