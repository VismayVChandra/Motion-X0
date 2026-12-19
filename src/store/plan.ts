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
  /** Comfort scores at or above this show advice to stop and consult, and are flagged for review. */
  comfortLimit: number;
  /** When the plan was first created; adherence counts from this day. */
  startedAt: number;
  updatedAt: number;
}

export type PlanInput = Pick<Plan, 'patientName' | 'level' | 'durationMin' | 'sessionsPerDay' | 'note'> &
  Partial<Pick<Plan, 'pattern' | 'sets' | 'maxLevel' | 'changes' | 'comfortLimit'>>;

export const PLAN_KEY = 'motionx.plan.v1';
export const PLAN_DURATIONS = [2, 5, 10, 15, 20] as const;
export const MAX_SESSIONS_PER_DAY = 6;
export const MAX_NAME_LENGTH = 60;
export const MAX_PLAN_NOTE_LENGTH = 300;
export const COMFORT_LIMIT_MIN = 4;
export const COMFORT_LIMIT_MAX = 9;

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
    startedAt: typeof r.startedAt === 'number' && r.startedAt > 0 ? r.startedAt : now,
    updatedAt: typeof r.updatedAt === 'number' && r.updatedAt > 0 ? r.updatedAt : now,
  };
}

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
      const next = sanitizePlan({ ...input, startedAt: plan.value?.startedAt ?? now, updatedAt: now });
      if (!next) return false;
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
