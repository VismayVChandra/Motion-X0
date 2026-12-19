import { describe, expect, it } from 'vitest';
import { sanitizePlan } from './plan';
import { decodePlanShare, encodePlanShare, planShareUrl } from './planShare';

const plan = sanitizePlan({
  patientName: 'ಆಶಾ ರಾವ್', // non-ASCII names survive
  level: 2,
  durationMin: 10,
  sessionsPerDay: 2,
  note: 'Stop if anything feels uncomfortable.',
  pattern: 'sets',
  sets: { count: 4, workSec: 180, restSec: 30 },
  maxLevel: 2,
  changes: 'locked',
  comfortLimit: 5,
  days: [true, true, true, true, true, true, false],
  progression: { enabled: true, everyDays: 14, increase: 'level', comfortGate: 3 },
  painCheck: true,
  painLimit: 6,
  direction: 'alternate',
  alternateMin: 5,
})!;

describe('prescription link', () => {
  it('round-trips every prescription field', () => {
    const back = decodePlanShare(encodePlanShare(plan))!;
    for (const [k, v] of Object.entries(back)) expect(plan[k as keyof typeof plan]).toEqual(v);
    expect(back.patientName).toBe('ಆಶಾ ರಾವ್');
  });

  it('is URL-safe and short enough for a QR code', () => {
    const p = encodePlanShare(plan);
    expect(p).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(p.length).toBeLessThan(350);
  });

  it('points at the app on the machine', () => {
    expect(planShareUrl(plan, 'ws://192.168.4.1/ws')).toMatch(/^http:\/\/192\.168\.4\.1\/#\/import\/[A-Za-z0-9_-]+$/);
  });

  it('rejects damaged or foreign links', () => {
    expect(decodePlanShare('not-a-plan')).toBeNull();
    expect(decodePlanShare('')).toBeNull();
    expect(decodePlanShare(btoa(JSON.stringify({ v: 1, level: 2 })))).toBeNull(); // no patient
    expect(decodePlanShare(btoa(JSON.stringify({ v: 99, patientName: 'A', level: 1 })))).toBeNull();
    expect(decodePlanShare(btoa(JSON.stringify([2, 'A', 1])))).toBeNull(); // wrong length
  });

  it('still reads the longer v1 links', () => {
    expect(decodePlanShare(btoa(JSON.stringify({ v: 1, patientName: 'Old', level: 2 })))).toMatchObject({ patientName: 'Old', level: 2 });
  });

  it('clamps unsafe values from a hand-made link', () => {
    const bad = btoa(JSON.stringify({ v: 1, patientName: 'A', level: 3, maxLevel: 1, painLimit: 99, comfortLimit: 1 }));
    expect(decodePlanShare(bad)).toMatchObject({ level: 3, maxLevel: 3, painLimit: 9, comfortLimit: 7 }); // old-scale 1 → 10 → clamped
  });

  it('converts comfort limits in links made before the scale was flipped', () => {
    const old = btoa(JSON.stringify({ v: 1, patientName: 'A', level: 1, comfortLimit: 7, progression: { enabled: true, comfortGate: 4 } }));
    expect(decodePlanShare(old)).toMatchObject({ comfortLimit: 4, progression: { comfortGate: 7 } });
  });
});
