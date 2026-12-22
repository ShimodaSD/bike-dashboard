// The workout the ride on screen followed: the last one loaded while it recorded, kept after Finish,
// so loading the next session's workout doesn't change how the finished ride is judged.
// Kept with the ride it belongs to (logger run folder + ride number): a browser that didn't watch
// this ride record falls back to the loaded workout.
import type { RideStatus, Status } from '../types/feed';
import type { Workout } from '../types/workout';
import { readStored, useStored, writeStored } from './stored';

type Kept = { ride: string; wo: Workout | null } | null;
const KEY = 'rideWorkout';
const idOf = (ride: Partial<RideStatus>) => `${ride.dir ?? ''}:${ride.n ?? 0}`;

/** The loaded workout: the logger's, or this browser's copy with an older logger that doesn't keep one. */
export const loadedWorkout = (status: Partial<Status>, local: Workout | null) => (status.workout !== undefined ? status.workout : local);

/** Called with each status from the feed, and when a workout is loaded or removed here. */
export function keepRideWorkout(status: Partial<Status>) {
  if (status.ride?.state !== 'recording') return;
  const next: Kept = { ride: idOf(status.ride), wo: loadedWorkout(status, readStored<Workout | null>('workout', null)) };
  if (JSON.stringify(next) !== JSON.stringify(readStored<Kept>(KEY, null))) writeStored(KEY, next);
}

export function useRideWorkout(ride: Partial<RideStatus>, loaded: Workout | null): Workout | null {
  const [kept] = useStored<Kept>(KEY, null);
  return ride.state === 'finished' && kept?.ride === idOf(ride) ? kept.wo : loaded;
}
