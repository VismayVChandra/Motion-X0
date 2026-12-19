import { describe, expect, it } from 'vitest';
import { sanitizePlan, type Plan } from '../store/plan';
import { buildSchedule, setsTotalSec } from './patterns';
import { clampChoice, manualDirections, maxLevelFor, sessionConfigFor, setupOptions } from './prescription';

const plan = (over: Record<string, unknown> = {}): Plan =>
  sanitizePlan({ patientName: 'Asha', level: 2, durationMin: 10, sessionsPerDay: 2, note: '', ...over })!;

describe('sets pattern', () => {
  it('builds sets with the motor stopped between them, no rest after the last one', () => {
    const sets = { count: 3, workSec: 120, restSec: 60 };
    expect(setsTotalSec(sets)).toBe(480);
    const s = buildSchedule('sets', 480, 2, sets);
    expect(s.map((p) => [p.name, p.start, p.end, p.level])).toEqual([
      ['Set', 0, 120, 2],
      ['Break', 120, 180, 0],
      ['Set', 180, 300, 2],
      ['Break', 300, 360, 0],
      ['Set', 360, 480, 2],
    ]);
  });
});

describe('plan prescription fields', () => {
  it('gives plans saved before Wave 7 the old behaviour', () => {
    const p = plan();
    expect(p).toMatchObject({ pattern: 'warmup', maxLevel: 3, changes: 'free', comfortLimit: 4 });
  });

  it('never lets the maximum speed sit below the prescribed level', () => {
    expect(plan({ level: 3, maxLevel: 1 }).maxLevel).toBe(3);
  });

  it('derives the session length from the sets', () => {
    const p = plan({ pattern: 'sets', sets: { count: 4, workSec: 180, restSec: 30 } });
    expect(p.durationMin).toBe(Math.ceil((4 * 180 + 3 * 30) / 60)); // 14
  });

  it('rejects odd values back to safe defaults', () => {
    const p = plan({ comfortLimit: 99, sets: { count: 50, workSec: 7, restSec: 5 }, changes: 'anything' });
    expect(p.comfortLimit).toBe(7); // highest allowed limit
    expect(p.sets).toEqual({ count: 10, workSec: 120, restSec: 60 });
    expect(p.changes).toBe('free');
  });
});

describe('what the patient may choose', () => {
  it('without a plan: everything except sets', () => {
    const o = setupOptions(null);
    expect(o.levels).toEqual([1, 2, 3]);
    expect(o.patterns).not.toContain('sets');
    expect(maxLevelFor(null)).toBe(3);
  });

  it('free: any duration and pattern, levels capped at the maximum speed', () => {
    const o = setupOptions(plan({ maxLevel: 2, pattern: 'sets' }));
    expect(o.levels).toEqual([1, 2]);
    expect(o.patterns).toContain('sets');
    expect(o.durations).toEqual([2, 5, 10, 15, 20]);
  });

  it('easier: only shorter and slower, same pattern', () => {
    const o = setupOptions(plan({ changes: 'easier', level: 2, durationMin: 10, pattern: 'intervals' }));
    expect(o.durations).toEqual([2, 5, 10]);
    expect(o.levels).toEqual([1, 2]);
    expect(o.patterns).toEqual(['intervals']);
  });

  it('locked: only the prescribed session', () => {
    const o = setupOptions(plan({ changes: 'locked', level: 1, durationMin: 5, pattern: 'constant' }));
    expect(o).toEqual({ durations: [5], levels: [1], patterns: ['constant'], directions: ['forward'], locked: true });
  });

  it('clamps a choice that is no longer allowed', () => {
    const p = plan({ changes: 'easier', level: 2, durationMin: 10, pattern: 'warmup' });
    expect(clampChoice({ minutes: 20, level: 3, pattern: 'constant', direction: 'backward' }, p)).toEqual({
      minutes: 10,
      level: 2,
      pattern: 'warmup',
      direction: 'forward', // the prescribed direction
    });
  });

  it('a sets session takes its length and sets from the plan', () => {
    const p = plan({ pattern: 'sets', sets: { count: 2, workSec: 60, restSec: 30 }, changes: 'locked' });
    expect(sessionConfigFor({ minutes: 20, level: 3, pattern: 'sets', direction: 'forward' }, p)).toEqual({
      durationSec: 150,
      level: 2,
      pattern: 'sets',
      sets: { count: 2, workSec: 60, restSec: 30 },
      direction: 'forward',
      alternateSec: 120,
    });
  });
});

describe('direction for the patient', () => {
  it('without a plan, or when the patient may change anything: all three directions', () => {
    expect(setupOptions(null).directions).toEqual(['forward', 'backward', 'alternate']);
    expect(setupOptions(plan({ changes: 'free', direction: 'backward' })).directions).toEqual(['forward', 'backward', 'alternate']);
  });

  it('shorter-or-slower and locked plans keep the therapist\'s direction', () => {
    expect(setupOptions(plan({ changes: 'easier', direction: 'backward' })).directions).toEqual(['backward']);
    expect(setupOptions(plan({ changes: 'locked', direction: 'alternate' })).directions).toEqual(['alternate']);
  });

  it('the patient\'s choice goes into the session; alternating uses the plan\'s interval', () => {
    const p = plan({ changes: 'free', alternateMin: 5 });
    expect(sessionConfigFor({ minutes: 10, level: 1, pattern: 'constant', direction: 'alternate' }, p)).toMatchObject({
      direction: 'alternate',
      alternateSec: 300,
    });
    expect(sessionConfigFor({ minutes: 10, level: 1, pattern: 'constant', direction: 'backward' }, null)).toMatchObject({
      direction: 'backward',
      alternateSec: 120,
    });
  });

  it('manual control on the Device screen follows the same rule', () => {
    expect(manualDirections(null)).toEqual(['fwd', 'rev']);
    expect(manualDirections(plan({ changes: 'locked', direction: 'forward' }))).toEqual(['fwd']);
    expect(manualDirections(plan({ changes: 'easier', direction: 'backward' }))).toEqual(['rev']);
    expect(manualDirections(plan({ changes: 'locked', direction: 'alternate' }))).toEqual(['fwd', 'rev']);
  });
});

