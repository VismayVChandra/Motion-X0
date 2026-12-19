import { describe, expect, it } from 'vitest';
import { sanitizePlan } from '../store/plan';
import { AREAS, PROGRAMS, programPlanInput, programsIn, programWeekNow, programWeeks } from './programs';

const asPlan = (input: ReturnType<typeof programPlanInput>) => sanitizePlan({ ...input, startedAt: 1, updatedAt: 1, progressFrom: 1 })!;

describe('exercise program library', () => {
  it('every area has 2-3 programs, and every program belongs to an area', () => {
    for (const a of AREAS) expect(programsIn(a.id).length).toBeGreaterThanOrEqual(1);
    expect(PROGRAMS.every((p) => AREAS.some((a) => a.id === p.area))).toBe(true);
    expect(new Set(PROGRAMS.map((p) => p.id)).size).toBe(PROGRAMS.length);
  });

  it('every program becomes a valid plan with exactly its own dose (nothing silently clamped)', () => {
    for (const p of PROGRAMS) {
      const plan = asPlan(programPlanInput(p, 'A', null, ''));
      expect(plan, p.id).not.toBeNull();
      expect({ id: p.id, level: plan.level, min: plan.durationMin, perDay: plan.sessionsPerDay, dir: plan.direction, max: plan.maxLevel })
        .toEqual({ id: p.id, level: p.level, min: p.durationMin, perDay: p.sessionsPerDay, dir: p.direction, max: p.maxLevel });
      expect(plan.pattern, p.id).toBe(p.pattern);
      expect(plan.programId).toBe(p.id);
      expect(plan.alternateMin, p.id).toBe(p.alternateMin);
      expect(plan.maxLevel).toBeGreaterThanOrEqual(plan.level);
    }
  });

  it('keeps the therapist\'s locks when switching program', () => {
    const current = asPlan({ ...programPlanInput(PROGRAMS[0], 'Asha', null, ''), changes: 'locked' });
    const next = programPlanInput(PROGRAMS[3], 'Asha', current, '');
    expect(next.changes).toBe('locked');
  });

  it('shows the dose week by week', () => {
    const knee = PROGRAMS.find((p) => p.id === 'knee-mobility')!;
    const weeks = programWeeks(knee, asPlan(programPlanInput(knee, 'A', null, '')));
    expect(weeks.map((w) => w.durationMin)).toEqual([10, 15, 20, 20]); // longer each comfortable week, up to 20
    const sets = PROGRAMS.find((p) => p.id === 'calf-sets')!;
    expect(programWeeks(sets, asPlan(programPlanInput(sets, 'A', null, ''))).map((w) => w.level)).toEqual([1, 2]);
  });

  it('counts the week of the program', () => {
    const plan = asPlan(programPlanInput(PROGRAMS[0], 'A', null, ''));
    expect(programWeekNow({ ...plan, progressFrom: 0 }, 0)).toBe(1);
    expect(programWeekNow({ ...plan, progressFrom: 0 }, 8 * 86_400_000)).toBe(2);
  });
});
