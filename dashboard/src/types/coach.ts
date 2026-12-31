// Claude through the logger (logger/coach.py): the evaluation of a ride (POST /coach) and training plans
// (POST /coach/plan). Both optional.

// status.coach: what the logger can do (ANTHROPIC_API_KEY / Garmin set up in .env)
export interface CoachStatus {
  claude: boolean;
  garmin: boolean;
  model: string;
}

export type CoachVerdict = 'great' | 'good' | 'mixed' | 'tough';

export interface CoachReview {
  headline: string;
  verdict: CoachVerdict;
  went_well: string[];
  to_improve: string[];
  load: string;
  next_session: string;
}

// One recent Garmin activity, as coach.py sends it back (the ones Claude saw).
export interface GarminRide {
  date: string | null;
  name: string | null;
  type: string;
  cycling: boolean;
  duration_min: number | null;
  tss: number | null;
  np_w: number | null;
}

export interface CoachResult {
  review: CoachReview;
  recent: GarminRide[];
  garmin_note: string | null;
  model: string;
}

// A training plan as Claude answers it (PLAN_SCHEMA in coach.py). Powers are whole % of FTP; a field a
// block doesn't use is 0. plan/plan.ts turns the blocks into a workout and checks them first.
export interface PlanBlock {
  kind: 'warmup' | 'steady' | 'intervals' | 'recovery' | 'cooldown' | 'free';
  seconds: number; from_pct: number; to_pct: number;
  repeats: number; on_seconds: number; on_pct: number; off_seconds: number; off_pct: number;
  cadence_rpm: number;
}
export type PlanEffort = 'rest' | 'easy' | 'moderate' | 'hard';
export interface PlanDay { date: string; effort: PlanEffort; name: string; why: string; blocks: PlanBlock[] }
export interface PlanAnswer {
  readiness: 'rest' | 'easy' | 'normal' | 'hard';
  headline: string; health: string; advice: string;
  days: PlanDay[];
}
export interface PlanResult {
  plan: PlanAnswer;
  used: { activities: number; sleep: number; hrv: number };   // what Garmin gave Claude, in records
  garmin_note: string | null;
  model: string;
}
