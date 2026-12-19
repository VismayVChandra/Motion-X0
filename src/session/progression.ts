import { addDays, startOfDay } from '../progress/stats';
import { PLAN_DURATIONS, PROGRESSION_MIN_SESSIONS, type Plan } from '../store/plan';
import type { SessionRecord } from '../store/sessions';
import { SETS_COUNT_MAX, setsTotalSec, type SpeedLevel } from './patterns';

/** One progression check at the end of a period. */
export interface ProgressCheck {
  /** When the period ended (local midnight). */
  at: number;
  result: 'up' | 'too_few' | 'comfort' | 'at_max';
  /** Scored sessions in the period, and their average comfort (null if none). */
  scored: number;
  avgComfort: number | null;
}

export interface EffectivePlan {
  /** The plan with today's dose (level, duration or sets) after the step-ups so far. */
  plan: Plan;
  steps: number;
  checks: ProgressCheck[];
  /** Next check (local midnight), or null when progression is off. */
  nextCheckAt: number | null;
}

/** Can the dose go one step higher from `plan`? */
function canStep(base: Plan, steps: number): boolean {
  if (base.progression.increase === 'level') return base.level + steps < base.maxLevel;
  if (base.pattern === 'sets') return base.sets.count + steps < SETS_COUNT_MAX;
  const i = PLAN_DURATIONS.indexOf(base.durationMin as (typeof PLAN_DURATIONS)[number]);
  return i >= 0 && i + steps < PLAN_DURATIONS.length - 1;
}

/** The base plan raised by `steps` steps. */
export function applySteps(base: Plan, steps: number): Plan {
  if (steps <= 0) return base;
  if (base.progression.increase === 'level') {
    return { ...base, level: Math.min(base.maxLevel, base.level + steps) as SpeedLevel };
  }
  if (base.pattern === 'sets') {
    const sets = { ...base.sets, count: Math.min(SETS_COUNT_MAX, base.sets.count + steps) };
    return { ...base, sets, durationMin: Math.ceil(setsTotalSec(sets) / 60) };
  }
  const i = PLAN_DURATIONS.indexOf(base.durationMin as (typeof PLAN_DURATIONS)[number]);
  if (i < 0) return base;
  return { ...base, durationMin: PLAN_DURATIONS[Math.min(PLAN_DURATIONS.length - 1, i + steps)] };
}

/**
 * Work out today's dose. Every `everyDays` from `progressFrom`, the dose steps up one step if, in
 * that period, the patient did at least PROGRESSION_MIN_SESSIONS sessions with a comfort score and
 * their average comfort was at least the therapist's gate (10 = very comfortable). Otherwise it holds. Derived from the
 * history each time, so it is always explainable and never changes the saved plan.
 */
export function effectivePlan(base: Plan, sessions: SessionRecord[], now = Date.now()): EffectivePlan {
  const p = base.progression;
  if (!p.enabled) return { plan: base, steps: 0, checks: [], nextCheckAt: null };
  const today = startOfDay(now);
  const checks: ProgressCheck[] = [];
  let steps = 0;
  let periodStart = startOfDay(base.progressFrom);
  for (let guard = 0; guard < 520; guard++) {
    const periodEnd = addDays(periodStart, p.everyDays);
    if (periodEnd > today) return { plan: applySteps(base, steps), steps, checks, nextCheckAt: periodEnd };
    const scored = sessions.filter(
      (s) => s.startedAt >= periodStart && s.startedAt < periodEnd && typeof s.comfort === 'number',
    );
    const avg = scored.length ? scored.reduce((sum, s) => sum + (s.comfort as number), 0) / scored.length : null;
    const avgComfort = avg === null ? null : Math.round(avg * 10) / 10;
    let result: ProgressCheck['result'];
    if (!canStep(base, steps)) result = 'at_max';
    else if (scored.length < PROGRESSION_MIN_SESSIONS) result = 'too_few';
    else if ((avg as number) < p.comfortGate) result = 'comfort'; // not comfortable enough yet
    else result = 'up';
    if (result === 'up') steps++;
    checks.push({ at: periodEnd, result, scored: scored.length, avgComfort });
    periodStart = periodEnd;
  }
  return { plan: applySteps(base, steps), steps, checks, nextCheckAt: null };
}
