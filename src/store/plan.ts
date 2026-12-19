import { signal, type Signal } from '@preact/signals';
import {
  DEFAULT_SETS,
  PATTERN_IDS,
  SETS_COUNT_MAX,
  SETS_REST_SEC,
  SETS_WORK_MIN,
  setsTotalSec,
  type PatternId,
  type SetsConfig,
  type SpeedLevel,
} from '../session/patterns';
import { COMFORT_ADVICE_THRESHOLD } from './sessions';
import type { KeyValueStorage } from './settings';

/** What the patient may change in session setup. */
export type PatientChanges = 'free' | 'easier' | 'locked';
export const PATIENT_CHANGES: PatientChanges[] = ['free', 'easier', 'locked'];

/** Automatic step-ups: every `everyDays`, if the patient did enough sessions with good comfort. */
export interface Progression {
  enabled: boolean;
  everyDays: 7 | 14;
  /** duration: next session length (or one more set) · level: one level faster, up to the maximum speed */
  increase: 'duration' | 'level';
  /** Step up only if the average comfort score in the period is at least this (10 = very comfortable). */
  comfortGate: number;
}
export const PROGRESSION_EVERY: Progression['everyDays'][] = [7, 14];
export const PROGRESSION_MIN_SESSIONS = 3;
export const DEFAULT_PROGRESSION: Progression = { enabled: false, everyDays: 7, increase: 'duration', comfortGate: 7 };
export const COMFORT_GATE_MIN = 5;
export const COMFORT_GATE_MAX = 9;

/** Weekdays the patient exercises, Monday first. */
export type ExerciseDays = [boolean, boolean, boolean, boolean, boolean, boolean, boolean];
export const ALL_DAYS: ExerciseDays = [true, true, true, true, true, true, true];

/** Exercise plan set by the therapist for the (single) patient using this device. */
export interface Plan {
  patientName: string;
  level: SpeedLevel;
  durationMin: number;
  sessionsPerDay: number;
  note: string;
  /** Prescribed pattern; preselected in session setup. */
  pattern: PatternId;
  /** Used when pattern is 'sets'; durationMin is then the sets' total, rounded up. */
  sets: SetsConfig;
  /** The patient can never choose a faster level than this (setup, Device screen, Simple mode). */
  maxLevel: SpeedLevel;
  /** free: any duration, level up to maxLevel, any pattern · easier: only shorter or slower, same pattern · locked: as prescribed. */
  changes: PatientChanges;
  /** Comfort scores at or below this show advice to stop and consult, and are flagged for review. */
  comfortLimit: number;
  /** Exercise days (Mon..Sun). Rest days are not counted as missed. */
  days: ExerciseDays;
  progression: Progression;
  /** Progression counts periods from here; reset when the therapist changes the dose or the progression. */
  progressFrom: number;
  /** Ask for a 0-10 pain score before each session; at or above painLimit the session does not start. */
  painCheck: boolean;
  painLimit: number;
  /** Prescribed direction (bidirectional machine); the patient cannot change it. */
  direction: 'forward' | 'backward' | 'alternate';
  /** For 'alternate': minutes in each direction before switching. */
  alternateMin: number;
  /** Exercise program this plan was started from ('' = set by hand). */
  programId: string;
  /** When the plan was first created; adherence counts from this day. */
  startedAt: number;
  updatedAt: number;
}

export type PlanInput = Pick<Plan, 'patientName' | 'level' | 'durationMin' | 'sessionsPerDay' | 'note'> &
  Partial<Pick<Plan, 'pattern' | 'sets' | 'maxLevel' | 'changes' | 'comfortLimit' | 'days' | 'progression' | 'painCheck' | 'painLimit' | 'direction' | 'alternateMin' | 'programId'>>;

export const PLAN_KEY = 'motionx.plan.v2';
/** Before v2, comfort limits were on the old scale (1 = very comfortable). */
export const LEGACY_PLAN_KEY = 'motionx.plan.v1';

/** Old-scale plan fields → current scale (comfort limit and progression gate are mirrored: 11 − x). */
export function upgradeLegacyPlan(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  const r = { ...(raw as Record<string, unknown>) };
  if (typeof r.comfortLimit === 'number') r.comfortLimit = 11 - r.comfortLimit;
  if (r.progression && typeof r.progression === 'object') {
    const pr = { ...(r.progression as Record<string, unknown>) };
    if (typeof pr.comfortGate === 'number') pr.comfortGate = 11 - pr.comfortGate;
    r.progression = pr;
  }
  return r;
}
export const PLAN_DURATIONS = [2, 5, 10, 15, 20] as const;
export const MAX_SESSIONS_PER_DAY = 6;
export const MAX_NAME_LENGTH = 60;
export const MAX_PLAN_NOTE_LENGTH = 300;
export const COMFORT_LIMIT_MIN = 2;
export const COMFORT_LIMIT_MAX = 7;
export const PAIN_LIMIT_MIN = 3;
export const PAIN_LIMIT_MAX = 9;
export const DEFAULT_PAIN_LIMIT = 7;
export const DIRECTIONS: Plan['direction'][] = ['forward', 'backward', 'alternate'];
export const ALTERNATE_MIN = [1, 2, 5] as const;

function sanitizeProgression(raw: unknown): Progression {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    enabled: r.enabled === true,
    everyDays: r.everyDays === 14 ? 14 : 7,
    increase: r.increase === 'level' ? 'level' : 'duration',
    comfortGate: clampInt(r.comfortGate, COMFORT_GATE_MIN, COMFORT_GATE_MAX, DEFAULT_PROGRESSION.comfortGate),
  };
}

function sanitizeDays(raw: unknown): ExerciseDays {
  if (!Array.isArray(raw) || raw.length !== 7) return [...ALL_DAYS];
  const days = raw.map((d) => d !== false) as ExerciseDays;
  return days.some(Boolean) ? days : [...ALL_DAYS]; // at least one exercise day
}

/** Is the day containing `ts` an exercise day? (local time; Monday = index 0) */
export const isExerciseDay = (plan: Plan, ts: number) => plan.days[(new Date(ts).getDay() + 6) % 7];

const clampInt = (v: unknown, min: number, max: number, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback;

function sanitizeSets(raw: unknown): SetsConfig {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const workMin = SETS_WORK_MIN.includes((r.workSec as number) / 60 as (typeof SETS_WORK_MIN)[number])
    ? (r.workSec as number)
    : DEFAULT_SETS.workSec;
  return {
    count: clampInt(r.count, 1, SETS_COUNT_MAX, DEFAULT_SETS.count),
    workSec: workMin,
    restSec: SETS_REST_SEC.includes(r.restSec as (typeof SETS_REST_SEC)[number]) ? (r.restSec as number) : DEFAULT_SETS.restSec,
  };
}

/** Validate and normalise plan fields. Returns null if the plan is unusable. */
export function sanitizePlan(raw: unknown): Plan | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const patientName = typeof r.patientName === 'string' ? r.patientName.trim().slice(0, MAX_NAME_LENGTH) : '';
  if (!patientName) return null;
  const level = r.level === 1 || r.level === 2 || r.level === 3 ? r.level : null;
  if (!level) return null;
  // Plans saved before these fields existed get the old behaviour: anything goes, limit 7.
  const pattern = PATTERN_IDS.includes(r.pattern as PatternId) ? (r.pattern as PatternId) : 'warmup';
  const sets = sanitizeSets(r.sets);
  const maxLevel = (r.maxLevel === 1 || r.maxLevel === 2 || r.maxLevel === 3 ? Math.max(r.maxLevel, level) : 3) as SpeedLevel;
  const durationMin =
    pattern === 'sets'
      ? Math.ceil(setsTotalSec(sets) / 60)
      : PLAN_DURATIONS.includes(r.durationMin as (typeof PLAN_DURATIONS)[number])
        ? (r.durationMin as number)
        : 10;
  const now = Date.now();
  const startedAt = typeof r.startedAt === 'number' && r.startedAt > 0 ? r.startedAt : now;
  return {
    patientName,
    level,
    durationMin,
    sessionsPerDay: clampInt(r.sessionsPerDay, 1, MAX_SESSIONS_PER_DAY, 1),
    note: typeof r.note === 'string' ? r.note.trim().slice(0, MAX_PLAN_NOTE_LENGTH) : '',
    pattern,
    sets,
    maxLevel,
    changes: PATIENT_CHANGES.includes(r.changes as PatientChanges) ? (r.changes as PatientChanges) : 'free',
    comfortLimit: clampInt(r.comfortLimit, COMFORT_LIMIT_MIN, COMFORT_LIMIT_MAX, COMFORT_ADVICE_THRESHOLD),
    days: sanitizeDays(r.days),
    progression: sanitizeProgression(r.progression),
    painCheck: r.painCheck === true,
    painLimit: clampInt(r.painLimit, PAIN_LIMIT_MIN, PAIN_LIMIT_MAX, DEFAULT_PAIN_LIMIT),
    direction: DIRECTIONS.includes(r.direction as Plan['direction']) ? (r.direction as Plan['direction']) : 'forward',
    alternateMin: ALTERNATE_MIN.includes(r.alternateMin as (typeof ALTERNATE_MIN)[number]) ? (r.alternateMin as number) : 2,
    programId: typeof r.programId === 'string' && /^[a-z0-9-]{1,40}$/.test(r.programId) ? r.programId : '',
    startedAt,
    updatedAt: typeof r.updatedAt === 'number' && r.updatedAt > 0 ? r.updatedAt : now,
    progressFrom: typeof r.progressFrom === 'number' && r.progressFrom > 0 ? r.progressFrom : startedAt,
  };
}

/** Changing any of these restarts the progression count (the therapist set a new starting dose). */
const doseKey = (p: Pick<Plan, 'level' | 'durationMin' | 'pattern' | 'sets' | 'progression' | 'maxLevel' | 'programId'>) =>
  JSON.stringify([p.level, p.durationMin, p.pattern, p.sets, p.progression, p.maxLevel, p.programId]);

export interface PlanStore {
  readonly plan: Signal<Plan | null>;
  /** Create or update. Keeps the original start date when editing. Returns false if invalid. */
  save(input: PlanInput): boolean;
  /** Set a complete plan as-is (sample data), keeping its dates. */
  restore(plan: Plan): boolean;
  clear(): void;
}

function safeStorage(): KeyValueStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function createPlanStore(storage: KeyValueStorage | null = safeStorage()): PlanStore {
  let initial: Plan | null = null;
  try {
    const raw = storage?.getItem(PLAN_KEY);
    if (raw) initial = sanitizePlan(JSON.parse(raw));
    else {
      const old = storage?.getItem(LEGACY_PLAN_KEY);
      if (old) {
        initial = sanitizePlan(upgradeLegacyPlan(JSON.parse(old)));
        if (initial) storage?.setItem(PLAN_KEY, JSON.stringify(initial));
      }
    }
  } catch {
    // corrupt → no plan
  }
  const plan = signal<Plan | null>(initial);
  const persist = () => {
    try {
      storage?.setItem(PLAN_KEY, plan.value ? JSON.stringify(plan.value) : '');
    } catch {
      // keep in memory
    }
  };

  return {
    plan,
    save(input) {
      const now = Date.now();
      const prev = plan.value;
      const draft = sanitizePlan({ ...input, startedAt: prev?.startedAt ?? now, updatedAt: now });
      if (!draft) return false;
      const next = { ...draft, progressFrom: prev && doseKey(prev) === doseKey(draft) ? prev.progressFrom : now };
      plan.value = next;
      persist();
      return true;
    },
    restore(p) {
      const next = sanitizePlan(p);
      if (!next) return false;
      plan.value = next;
      persist();
      return true;
    },
    clear() {
      plan.value = null;
      persist();
    },
  };
}

export const planStore = createPlanStore();

/** The comfort score that triggers advice: the plan's, or the default when there is no plan. */
export const comfortLimit = () => planStore.plan.value?.comfortLimit ?? COMFORT_ADVICE_THRESHOLD;
