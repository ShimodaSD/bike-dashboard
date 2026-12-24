// Top of every page, when this tab can't run the ride: which browser can, or where it is running.
import { canConnect, canRunRide, isDemo, useHost } from '../backend/api';
import { WEB } from '../backend/mode';

const onThisComputer = () => ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);

export function EngineNotice() {
  const host = useHost();
  if (WEB) {
    if (isDemo()) return (
      <div className="web-notice demo" role="status">Demo ride: a simulated trainer and watch. Nothing is saved.
        {' '}<a href={location.pathname}>Leave the demo</a></div>);
    return canConnect() ? null : (
      <div className="web-notice" role="alert">This browser can’t connect to Bluetooth devices. Open this page in
        {' '}<b>Chrome</b> or <b>Edge</b> on a computer or an Android phone (Safari and iPhone don’t support it).
        {' '}<a href="?demo">Try the demo ride</a></div>);
  }
  if (!host || host.here) return null;
  if (host.running) return onThisComputer() && canRunRide() ? (
    <div className="web-notice demo" role="status">The ride runs in another tab on this computer. You can follow it and use the ride buttons
      here. To run it here, close that tab.</div>) : null;
  return onThisComputer() ? (
    <div className="web-notice" role="alert">This browser can’t connect to Bluetooth devices. Open <b>{location.origin}</b> in
      {' '}<b>Chrome</b> or <b>Edge</b> on this computer (Safari and Firefox don’t support it), and keep that tab open while you ride.</div>) : (
    <div className="web-notice" role="alert">No dashboard is open on the computer by the bike. Open it there in <b>Chrome</b> or <b>Edge</b>:
      {' '}that tab connects to the trainer and records the ride.</div>);
}
