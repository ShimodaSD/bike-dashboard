// The strip on top of Live: preview, paused, or the finished ride with its Download and Send buttons.
import { useId, type ReactNode } from 'react';
import { fitHref, post } from '../backend/api';
import { WEB } from '../backend/mode';
import { useArmed } from '../hooks/hooks';
import type { RideStatus } from '../types/feed';
import { armedCls } from '../ui/controls';
import { PRESS } from '../util/input';
import { fmtT } from '../util/ride';

// Which Download / Send buttons were used, for which .fit
export interface Sent { fit: string | null; to: string[] }
export const NOT_SENT: Sent = { fit: null, to: [] };

// Strava / Garmin: download the .FIT and open the site's upload page in a new tab, ready
// to drag the file in (Strava's API needs a paid plan).
const Check = () => <svg className="check" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
  <path d="M2.5 7.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>;

// Download / Send buttons. Once used for this ride they show a check and drop their fill,
// so the finished screen tells you what you already did.
// An optional note under the button says what a press does (read out with it too).
interface SendToProps {
  ride: Partial<RideStatus>; href?: string; label: string; className?: string; used: boolean; onDownload: () => void;
  note?: string;
}
function SendTo({ ride, href, label, className = '', used, onDownload, note }: SendToProps) {
  const noteId = useId();
  const btn = <a className={'btn ' + (used ? 'used' : className)} href={fitHref()} download={ride.fit ?? undefined}
            aria-label={used ? `${label} (done)` : undefined} aria-describedby={note ? noteId : undefined}
            onClick={() => { onDownload(); if (href) window.open(href, '_blank', 'noopener'); }}>{used && <Check />}{label}</a>;
  return note ? <span className="send">{btn}<small id={noteId}>{note}</small></span> : btn;
}

// Ride strip: one band for preview, paused and finished.
// While recording it is only read out by screen readers: the red line on top, the Live tab's dot and
// the REC badge in Ride time already say it, and the first screen is kept for the numbers.
interface RideStripProps {
  ride: Partial<RideStatus>; seconds: number; startArmed: boolean; lapFlash: number; sent: Sent;
  onDownload: (...to: string[]) => void;
  onFtpTest?: () => void;                           // Start FTP test (ready state)
  onResume?: () => void;                            // Resume ride (finished state); posts /resume without it
  ftpTest?: boolean;                                // this ride is an FTP test
  noTrainer?: boolean;                              // no trainer: the ride can't start until one connects
  connect?: (() => void) | null;                    // opens the Bluetooth list, where this tab can
}
// Shown in place of the preview line, and under a finished ride, while Start is Connect trainer.
const NO_TRAINER = 'No trainer connected. Connect one to start the ride.';
export function RideStrip({ ride, seconds, startArmed, lapFlash, sent, onDownload, onFtpTest, onResume, ftpTest, noTrainer, connect }: RideStripProps) {
  const dir = ride.dir ? `${ride.dir}/` : 'the ride folder';
  let cls = 'ready', body: ReactNode;
  if (ride.state === 'recording' && noTrainer && !ride.paused) {
    // the tab was reloaded, or the trainer dropped: the ride is safe and goes on once it is back
    cls = 'rec paused';
    body = <><span className="badge paused">Waiting</span>
      <span>No trainer: the ride timer waits and goes on by itself once the trainer is connected.{connect ? '' : ' Connect it in the tab that runs the ride.'}</span>
      {connect && <span className="strip-acts"><button className="primary" onClick={connect}>Connect trainer</button></span>}</>;
  } else if (ride.state === 'recording') {
    cls = ride.paused ? 'rec paused' : 'rec';
    body = ride.paused ? <><span className="badge paused">Paused</span>
      <span>{ftpTest ? 'FTP test' : 'Ride'} {ride.n || 1} paused · the timer{ftpTest ? ', the test' : ''} and the workout wait. Nothing is recorded until you press <b>Resume</b>.</span></>
      : <><span className="badge rec">REC</span>
      <span>Recording {ftpTest ? 'FTP test' : 'ride'} {ride.n || 1} · {WEB ? <>kept in this browser until you download it</> : <>saved every second to <b>{dir}</b></>}</span>
      {lapFlash ? <span className="flash">Lap {lapFlash} started</span> : null}</>;
  } else if (ride.state === 'finished' && ride.fit) {
    cls = 'done';
    const used: string[] = sent.fit === ride.fit ? sent.to : [];
    body = <>
      <span className="badge done">{ride.saved === false ? 'Finished' : 'Saved'}</span>
      <span className="what">{WEB ? 'Ride finished' : ride.saved === false ? 'Saving…' : 'Saved on this computer'} · {fmtT(seconds)}<small>{WEB ? `${ride.fit} is ready to download` : `${ride.fit} in ${dir}`}</small></span>
      <button className="quiet resume" onClick={onResume ?? (() => post('/resume'))}>Resume ride</button>
      <ClearRide />
      <span className="actions">
        <SendTo ride={ride} className="primary" label="Download .FIT" used={used.includes('file')} onDownload={() => onDownload('file')} />
        <SendTo ride={ride} className="strava" href="https://www.strava.com/upload/select" label="Send to Strava"
                used={used.includes('strava')} onDownload={() => onDownload('strava', 'file')} />
        <SendTo ride={ride} href="https://connect.garmin.com/modern/import-data" label="Send to Garmin Connect"
                note="Downloads the .FIT file, then opens Garmin Connect’s Import Data page: drag the file in there."
                used={used.includes('garmin')} onDownload={() => onDownload('garmin', 'file')} />
      </span>
      <span className={'hint' + (used.length ? '' : ' next')}>{used.length
        ? <>Downloaded {ride.fit}. Drag it into the upload page to finish.</>
        : <>Not on Strava or Garmin yet. <b>Send to…</b> downloads the .FIT and opens the upload page: drag the file in.</>}</span>
      {noTrainer && <span className="warn">{NO_TRAINER}</span>}
      {startArmed && <span className="warn">{WEB ? 'Starting again replaces this ride. Download the .FIT first to keep it.' : `Starting again clears these buttons. The file stays in ${dir}`}</span>}</>;
  } else if (ride.state === 'finished') {
    body = <><span>Ride finished. Nothing was recorded.</span><ClearRide />{noTrainer && <span className="warn">{NO_TRAINER}</span>}</>;
  } else if (noTrainer) {
    cls = 'ready no-trainer';
    body = <><span className="badge no-trainer">No trainer</span>
      <span>Connect a trainer to start the ride. Nothing can be recorded without one.</span></>;
  } else {
    body = <><span className="badge">Preview</span>
      <span>Live numbers only. Nothing is saved until you press <b>Start</b>.</span>
      {onFtpTest && <span className="strip-acts"><button onClick={onFtpTest}>Start FTP test</button></span>}</>;
  }
  return <div className={'strip ' + cls} role="status" aria-live="polite">{body}</div>;
}

// Clear on Live, once the ride is finished (the strip has no ride to clear while recording):
// a second press clears, like Settings › Clear all data.
function ClearRide() {
  const [armed, press] = useArmed();
  return <button className={armedCls(armed, armed ? 'clear' : 'quiet clear')} onClick={() => press(() => post('/clear'))}
                 title={WEB ? 'Empties the dashboard. Download the .FIT first to keep the ride.' : 'Empties the dashboard. Files in the ride folder are kept.'}>
    {armed ? `${PRESS} again to clear` : 'Clear'}</button>;
}
