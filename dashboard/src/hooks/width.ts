// An element's width, kept up to date (a ref callback, so it follows the node): for the plain SVG charts.
import { useCallback, useRef, useState } from 'react';

export function useWidth(): [(n: HTMLDivElement | null) => void, number] {
  const [w, setW] = useState(0);
  const ro = useRef<ResizeObserver | null>(null);
  const ref = useCallback((n: HTMLDivElement | null) => {
    ro.current?.disconnect();
    if (!n) return;
    setW(n.clientWidth);
    if (typeof ResizeObserver !== 'undefined') {
      ro.current = new ResizeObserver(([e]) => setW(Math.round(e.contentRect.width)));
      ro.current.observe(n);
    }
  }, []);
  return [ref, w];
}
