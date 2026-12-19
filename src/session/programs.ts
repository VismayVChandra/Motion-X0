import type { Plan, PlanInput, Progression } from '../store/plan';
import type { PatternId, SetsConfig, SpeedLevel } from './patterns';
import { applySteps } from './progression';

/**
 * Exercise program library: plan templates grouped by body area, built from what the machine
 * can do (direction, speed, pattern, dose). General exercise templates, not medical advice:
 * the therapist (or the patient, when the plan allows it) chooses one. Texts live in the locale
 * files under programs.<id> and area.<id>.
 */
export type AreaId = 'calf' | 'knee' | 'thigh' | 'legs' | 'start';

export interface ProgramDef {
  id: string;
  area: AreaId;
  /** Suggested length of the program in weeks (shown as "week 2 of 3"). */
  weeks: number;
  direction: Plan['direction'];
  alternateMin: number;
  pattern: PatternId;
  level: SpeedLevel;
  durationMin: number;
  sets?: SetsConfig;
  sessionsPerDay: number;
  /** Exercise days, Monday first. */
  days: Plan['days'];
  maxLevel: SpeedLevel;
  progression: Progression;
  comfortLimit: number;
  painCheck: boolean;
  painLimit: number;
}

const D7: Plan['days'] = [true, true, true, true, true, true, true];
const D6: Plan['days'] = [true, true, true, true, true, true, false];
const D5: Plan['days'] = [true, true, true, true, true, false, false];
const MWF: Plan['days'] = [true, false, true, false, true, false, false];
const weekly = (increase: Progression['increase'], comfortGate = 7): Progression => ({
  enabled: true,
  everyDays: 7,
  increase,
  comfortGate,
});
const NONE: Progression = { enabled: false, everyDays: 7, increase: 'duration', comfortGate: 7 };

const base = { alternateMin: 2, comfortLimit: 4, painCheck: true, painLimit: 6 } as const;

export const PROGRAMS: ProgramDef[] = [
  // ---- Calf & ankle
  { ...base, id: 'calf-mobility', area: 'calf', weeks: 3, direction: 'alternate', alternateMin: 1, pattern: 'constant', level: 1, durationMin: 5, sessionsPerDay: 2, days: D6, maxLevel: 2, progression: weekly('duration') },
  { ...base, id: 'calf-sets', area: 'calf', weeks: 2, direction: 'alternate', alternateMin: 1, pattern: 'sets', level: 1, durationMin: 8, sets: { count: 3, workSec: 120, restSec: 60 }, sessionsPerDay: 2, days: D6, maxLevel: 2, progression: weekly('level') },
  { ...base, id: 'calf-pumps', area: 'calf', weeks: 2, direction: 'forward', pattern: 'constant', level: 1, durationMin: 2, sessionsPerDay: 4, days: D7, maxLevel: 1, progression: NONE },
  // ---- Knee
  { ...base, id: 'knee-mobility', area: 'knee', weeks: 4, direction: 'forward', pattern: 'warmup', level: 1, durationMin: 10, sessionsPerDay: 2, days: D6, maxLevel: 2, progression: weekly('duration'), painLimit: 5 },
  { ...base, id: 'knee-both', area: 'knee', weeks: 3, direction: 'alternate', pattern: 'warmup', level: 1, durationMin: 10, sessionsPerDay: 2, days: D6, maxLevel: 2, progression: weekly('level'), painLimit: 5 },
  { ...base, id: 'knee-endurance', area: 'knee', weeks: 4, direction: 'forward', pattern: 'intervals', level: 2, durationMin: 15, sessionsPerDay: 1, days: D5, maxLevel: 3, progression: weekly('duration') },
  // ---- Thigh
  { ...base, id: 'thigh-warmup', area: 'thigh', weeks: 2, direction: 'forward', pattern: 'warmup', level: 2, durationMin: 5, sessionsPerDay: 1, days: D7, maxLevel: 2, progression: NONE },
  { ...base, id: 'thigh-backward', area: 'thigh', weeks: 3, direction: 'backward', pattern: 'constant', level: 1, durationMin: 10, sessionsPerDay: 2, days: D5, maxLevel: 2, progression: weekly('level') },
  { ...base, id: 'thigh-intervals', area: 'thigh', weeks: 4, direction: 'forward', pattern: 'intervals', level: 2, durationMin: 15, sessionsPerDay: 1, days: MWF, maxLevel: 3, progression: weekly('duration', 8) },
  // ---- Whole leg & circulation
  { ...base, id: 'legs-often', area: 'legs', weeks: 2, direction: 'forward', pattern: 'constant', level: 1, durationMin: 2, sessionsPerDay: 4, days: D7, maxLevel: 1, progression: NONE, painCheck: false },
  { ...base, id: 'legs-morning', area: 'legs', weeks: 3, direction: 'alternate', pattern: 'warmup', level: 1, durationMin: 5, sessionsPerDay: 1, days: D7, maxLevel: 2, progression: weekly('duration') },
  // ---- Getting started
  { ...base, id: 'start-first', area: 'start', weeks: 3, direction: 'forward', pattern: 'constant', level: 1, durationMin: 2, sessionsPerDay: 2, days: D5, maxLevel: 1, progression: weekly('duration'), painLimit: 5 },
];

export const AREAS: { id: AreaId; icon: 'activity' | 'gauge' | 'flame' | 'timer' | 'play' }[] = [
  { id: 'calf', icon: 'activity' },
  { id: 'knee', icon: 'gauge' },
  { id: 'thigh', icon: 'flame' },
  { id: 'legs', icon: 'timer' },
  { id: 'start', icon: 'play' },
];

export const programById = (id: string | null | undefined) => PROGRAMS.find((p) => p.id === id) ?? null;
export const programsIn = (area: AreaId) => PROGRAMS.filter((p) => p.area === area);
export const isAreaId = (v: unknown): v is AreaId => AREAS.some((a) => a.id === v);

/**
 * Plan fields for a program. The locks ('changes') and the patient's name come from the current
 * plan when there is one, so a therapist's settings are kept.
 */
export function programPlanInput(p: ProgramDef, patientName: string, current: Plan | null, note: string): PlanInput {
  return {
    patientName,
    level: p.level,
    durationMin: p.durationMin,
    sessionsPerDay: p.sessionsPerDay,
    note,
    pattern: p.pattern,
    sets: p.sets ?? current?.sets,
    maxLevel: p.maxLevel,
    changes: current?.changes ?? 'free',
    comfortLimit: p.comfortLimit,
    days: [...p.days] as Plan['days'],
    progression: { ...p.progression },
    painCheck: p.painCheck,
    painLimit: p.painLimit,
    direction: p.direction,
    alternateMin: p.alternateMin,
    programId: p.id,
  };
}

/** The dose in each week of the program, if every week's check steps up (the best case). */
export function programWeeks(p: ProgramDef, asPlan: Plan): Plan[] {
  return Array.from({ length: p.weeks }, (_, i) => (p.progression.enabled ? applySteps(asPlan, i) : asPlan));
}

/** Week of the program today (1-based), counted from when the plan last started. */
export function programWeekNow(plan: Plan, now = Date.now()): number {
  return Math.max(1, Math.floor((now - plan.progressFrom) / (7 * 86_400_000)) + 1);
}
