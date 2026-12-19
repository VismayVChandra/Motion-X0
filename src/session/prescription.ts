import { PLAN_DURATIONS, type Plan } from '../store/plan';
import { setsTotalSec, type PatternId, type SpeedLevel } from './patterns';
import type { SessionConfig } from './runner';

/** Patterns a patient can pick without a therapist's plan (sets need a prescription). */
export const OPEN_PATTERNS: PatternId[] = ['constant', 'warmup', 'intervals'];

export interface SetupChoice {
  minutes: number;
  level: SpeedLevel;
  pattern: PatternId;
}

/** What session setup offers under the therapist's plan. Empty durations: the length is fixed by the sets. */
export interface SetupOptions {
  durations: number[];
  levels: SpeedLevel[];
  patterns: PatternId[];
  /** The patient cannot change anything: setup shows the prescribed session only. */
  locked: boolean;
}

const levelsUpTo = (max: SpeedLevel): SpeedLevel[] => ([1, 2, 3] as SpeedLevel[]).filter((l) => l <= max);

/** Highest level the patient may use anywhere in the app (setup, Device screen, Simple mode). */
export const maxLevelFor = (plan: Plan | null): SpeedLevel => plan?.maxLevel ?? 3;

/**
 * Limits the machine stores and enforces for the IR remote and the keypad too. The keypad timer
 * may not exceed today's prescribed length unless the patient may change anything.
 */
export function machineLimitsFor(plan: Plan | null): { maxLevel: SpeedLevel; maxMin: number } {
  if (!plan) return { maxLevel: 3, maxMin: 60 };
  return { maxLevel: plan.maxLevel, maxMin: plan.changes === 'free' ? 60 : Math.min(60, Math.max(1, plan.durationMin)) };
}

export function setupOptions(plan: Plan | null): SetupOptions {
  const all = [...PLAN_DURATIONS];
  if (!plan) return { durations: all, levels: [1, 2, 3], patterns: OPEN_PATTERNS, locked: false };
  const setsPlan = plan.pattern === 'sets';
  if (plan.changes === 'locked') {
    return { durations: setsPlan ? [] : [plan.durationMin], levels: [plan.level], patterns: [plan.pattern], locked: true };
  }
  if (plan.changes === 'easier') {
    return {
      durations: setsPlan ? [] : all.filter((m) => m <= plan.durationMin),
      levels: levelsUpTo(plan.level),
      patterns: [plan.pattern],
      locked: false,
    };
  }
  return {
    durations: all,
    levels: levelsUpTo(plan.maxLevel),
    patterns: setsPlan ? [...OPEN_PATTERNS, 'sets'] : OPEN_PATTERNS,
    locked: false,
  };
}

/** The choice the plan prescribes. */
export const prescribedChoice = (plan: Plan): SetupChoice => ({
  minutes: plan.durationMin,
  level: plan.level,
  pattern: plan.pattern,
});

/** Bring a choice within what the plan allows (nearest allowed value, never above a limit). */
export function clampChoice(choice: SetupChoice, plan: Plan | null): SetupChoice {
  const opt = setupOptions(plan);
  const pattern = opt.patterns.includes(choice.pattern) ? choice.pattern : (plan?.pattern ?? opt.patterns[0]);
  const level = opt.levels.includes(choice.level)
    ? choice.level
    : (opt.levels.filter((l) => l <= choice.level).pop() ?? opt.levels[0]);
  let minutes = choice.minutes;
  if (pattern === 'sets' && plan) minutes = plan.durationMin;
  else if (opt.durations.length && !opt.durations.includes(minutes)) {
    minutes = opt.durations.filter((m) => m <= minutes).pop() ?? opt.durations[0];
  }
  return { minutes, level, pattern };
}

/** The runner configuration for a (clamped) choice: sets sessions take their length from the plan. */
export function sessionConfigFor(choice: SetupChoice, plan: Plan | null): SessionConfig {
  const c = clampChoice(choice, plan);
  const dir = plan ? { direction: plan.direction, alternateSec: plan.alternateMin * 60 } : {};
  if (c.pattern === 'sets' && plan) {
    return { durationSec: setsTotalSec(plan.sets), level: c.level, pattern: 'sets', sets: { ...plan.sets }, ...dir };
  }
  return { durationSec: c.minutes * 60, level: c.level, pattern: c.pattern === 'sets' ? 'warmup' : c.pattern, ...dir };
}
