// The browser's own voice (speechSynthesis), with one rule on top: never two lines at once.
// A line of equal or higher priority cuts off the one being said; a lower one waits in a single
// slot, and a newer line replaces it there, so a stale "30 seconds" is never said after the step
// changed. Lines are kept short: Chrome cuts long utterances off.
// Voices that run on this computer (localService) come first: it works with no internet.
import { useSyncExternalStore } from 'react';
import type { Cue } from './cues';

export const speechAvailable = () => typeof window !== 'undefined' && 'speechSynthesis' in window
  && typeof window.SpeechSynthesisUtterance === 'function';

// ------------------------------------------------------------------ voices (they load late: voiceschanged)
const NONE: SpeechSynthesisVoice[] = [];
let voices: SpeechSynthesisVoice[] = NONE;
const voiceListeners = new Set<() => void>();
function loadVoices() {
  const v = speechSynthesis.getVoices();
  if (v.length !== voices.length) { voices = v; voiceListeners.forEach(l => l()); }
}
function subscribeVoices(cb: () => void) {
  if (!speechAvailable()) return () => {};
  if (!voiceListeners.size) speechSynthesis.addEventListener('voiceschanged', loadVoices);
  voiceListeners.add(cb);
  loadVoices();
  return () => {
    voiceListeners.delete(cb);
    if (!voiceListeners.size) speechSynthesis.removeEventListener('voiceschanged', loadVoices);
  };
}
export const useVoices = () => useSyncExternalStore(subscribeVoices, () => voices, () => NONE);

// The chosen voice, else one on this computer in the page's language, else any on this computer.
export function pickVoice(list: SpeechSynthesisVoice[], uri: string, lang = navigator.language): SpeechSynthesisVoice | null {
  if (uri) { const v = list.find(x => x.voiceURI === uri); if (v) return v; }
  const local = list.filter(v => v.localService);
  const base = lang.split('-')[0].toLowerCase();
  return local.find(v => v.lang === lang && v.default) ?? local.find(v => v.lang === lang)
    ?? local.find(v => v.lang.toLowerCase().startsWith(base)) ?? local[0] ?? null;
}

// ------------------------------------------------------------------ saying it
interface Opts { voice: string; rate: number }
let current: { u: SpeechSynthesisUtterance; pri: number } | null = null;    // kept: Chrome drops onend of a collected utterance
let pending: { text: string; pri: number; opts: Opts } | null = null;
let log: ((text: string) => void) | null = null;

// Tests and the demo page can watch what is said.
export function onSpoken(fn: ((text: string) => void) | null) { log = fn; }

function start(text: string, pri: number, opts: Opts) {
  const u = new SpeechSynthesisUtterance(text);
  const v = pickVoice(speechSynthesis.getVoices(), opts.voice);
  if (v) { u.voice = v; u.lang = v.lang; }
  u.rate = opts.rate;
  const done = () => {
    if (current?.u !== u) return;
    current = null;
    const next = pending; pending = null;
    if (next) start(next.text, next.pri, next.opts);
  };
  u.onend = done; u.onerror = done;
  current = { u, pri };
  log?.(text);
  speechSynthesis.speak(u);
}

export function say(cues: Cue[], opts: Opts) {
  if (!cues.length || !speechAvailable()) return;
  const text = cues.map(c => c.text).join(' '), pri = Math.max(...cues.map(c => c.pri));
  if (current && speechSynthesis.speaking && pri < current.pri) { pending = { text, pri, opts }; return; }
  pending = null;
  if (current || speechSynthesis.speaking || speechSynthesis.pending) { current = null; speechSynthesis.cancel(); }
  start(text, pri, opts);
}

export function stopSpeaking() {
  pending = null; current = null;
  if (speechAvailable()) speechSynthesis.cancel();
}

// Chrome only speaks after the page was pressed once. Any tap or key (Start, say) unlocks it with a
// silent line, the same way the beep unlocks its AudioContext.
let unlocked = false;
function unlock() {
  if (unlocked || !speechAvailable()) return;
  unlocked = true;
  const u = new SpeechSynthesisUtterance(' ');
  u.volume = 0;
  speechSynthesis.speak(u);
}
if (typeof document !== 'undefined')
  for (const ev of ['pointerdown', 'keydown']) document.addEventListener(ev, unlock, { capture: true, once: true });
