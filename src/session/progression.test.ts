import { describe, expect, it } from 'vitest';
import { streaks, todayProgress, weeklyAdherence } from '../progress/stats';
import { sanitizePlan, type Plan } from '../store/plan';
import type { SessionRecord } from '../store/sessions';
import { effectivePlan } from './progression';

// Monday 5 Jan 2026, 09:00 local
const MON = new Date(2026, 0, 5, 9).getTime();
const at = (day: number, hour = 9) => new Date(2026, 0, 5 + day, hour).getTime();

const plan = (over: Record<string, unknown> = {}): Plan =>
  sanitizePlan({
    patientName: 'Asha',
    level: 1,
    durationMin: 5,
    sessionsPerDay: 1,
    note: '',
    maxLevel: 3,
    startedAt: MON,
    progressFrom: MON,
    progression: { enabled: true, everyDays: 7, increase: 'duration', comfortGate: 7 },
    ...over,
  })!;

const session = (day: number, comfort: number | null, activeSec = 300): SessionRecord => ({
  id: `s${day}-${comfort}`,
  startedAt: at(day),
  endedAt: at(day) + activeSec * 1000,
  plannedSec: activeSec,
  activeSec,
  level: 1,
  pattern: 'constant',
  cycles: 0,
  endReason: 'completed',
  mode: 'demo',
  comfort,
  note: '',
  prePain: null,
});

describe('progression', () => {
  it('is off unless the therapist turns it on', () => {
    const r = effectivePlan(plan({ progression: { enabled: false } }), [], at(30));
    expect(r).toMatchObject({ steps: 0, nextCheckAt: null });
  });

  it('steps up to the next duration after a week with enough comfortable sessions', () => {
    const s = [session(0, 8), session(2, 9), session(4, 7)]; // comfortable (10 = best)
    const r = effectivePlan(plan(), s, at(7));
    expect(r.steps).toBe(1);
    expect(r.plan.durationMin).toBe(10);
    expect(r.checks[0]).toMatchObject({ result: 'up', scored: 3, avgComfort: 8 });
    expect(r.nextCheckAt).toBe(new Date(2026, 0, 19).getTime());
  });

  it('holds when comfort was below the gate, and says why', () => {
    const r = effectivePlan(plan(), [session(0, 5), session(2, 6), session(4, 6)], at(7));
    expect(r.steps).toBe(0);
    expect(r.checks[0].result).toBe('comfort');
  });

  it('holds when there were too few scored sessions', () => {
    const r = effectivePlan(plan(), [session(0, 9), session(2, null)], at(7));
    expect(r.checks[0]).toMatchObject({ result: 'too_few', scored: 1 });
  });

  it('a level progression never goes above the maximum speed', () => {
    const p = plan({ maxLevel: 2, progression: { enabled: true, everyDays: 7, increase: 'level', comfortGate: 7 } });
    const s = [0, 1, 2, 7, 8, 9, 14, 15, 16].map((d) => session(d, 9));
    const r = effectivePlan(p, s, at(21));
    expect(r.plan.level).toBe(2);
    expect(r.checks.map((c) => c.result)).toEqual(['up', 'at_max', 'at_max']);
  });

  it('a sets plan gains one set per step', () => {
    const p = plan({ pattern: 'sets', sets: { count: 2, workSec: 60, restSec: 30 } });
    const r = effectivePlan(p, [session(0, 10), session(1, 10), session(2, 10)], at(7));
    expect(r.plan.sets.count).toBe(3);
    expect(r.plan.durationMin).toBe(Math.ceil((3 * 60 + 2 * 30) / 60));
  });

  it('starts counting again when the therapist changes the dose', () => {
    const p = plan({ progressFrom: at(5) }); // edited on Saturday
    const r = effectivePlan(p, [session(0, 10), session(1, 10), session(2, 10)], at(7));
    expect(r.steps).toBe(0); // the first week since the edit is not over yet
    expect(r.nextCheckAt).toBe(new Date(2026, 0, 17).getTime());
  });
});

describe('exercise days', () => {
  const weekdays = plan({ days: [true, true, true, true, true, false, false], progression: { enabled: false } });

  it('has no target on a rest day', () => {
    expect(todayProgress([], weekdays, at(5)).target).toBe(0); // Saturday
    expect(todayProgress([], weekdays, at(4)).target).toBe(1); // Friday
  });

  it('does not count rest days as missed in adherence', () => {
    const s = [0, 1, 2, 3, 4].map((d) => session(d, 9));
    const [week] = weeklyAdherence(s, weekdays, 1, at(6, 20)); // Sunday evening
    expect(week).toMatchObject({ done: 5, planned: 5, pct: 100 });
  });

  it('keeps the streak across rest days', () => {
    const s = [0, 1, 2, 3, 4, 7].map((d) => session(d, 9)); // Mon-Fri, then the next Monday
    expect(streaks(s, weekdays, at(7, 20)).current).toBe(6);
  });

  it('a plan needs at least one exercise day', () => {
    expect(plan({ days: [false, false, false, false, false, false, false] }).days.every(Boolean)).toBe(true);
  });
});

describe('progress summary', () => {
  it('sums the period on exercise days and averages comfort and pain', async () => {
    const { periodSummary } = await import('../progress/stats');
    const p = plan({ days: [true, true, true, true, true, false, false], progression: { enabled: false } });
    const s = [0, 1, 2, 3].map((d) => ({ ...session(d, 9 - d), prePain: d })); // Mon-Thu, Fri missed
    const r = periodSummary(s, p, 7, at(6, 20), { comfort: 6, pain: 3 }); // Sunday evening
    expect(r).toMatchObject({ done: 4, planned: 5, pct: 80, minutes: 20, avgComfort: 7.5, lowComfort: 1, avgPain: 1.5, highPain: 1 });
    expect(r.sessions).toHaveLength(4);
  });
});
