import { describe, expect, it } from 'vitest';
import { makeSampleData } from './demoData';
import { DEFAULT_SETTINGS, hashPin } from './settings';
import { backupFileName, makeBackup, parseBackup } from './backup';

describe('backup', () => {
  it('round-trips sessions, plan and settings, PIN included', () => {
    const { plan, sessions } = makeSampleData();
    const settings = { ...DEFAULT_SETTINGS, language: 'kn', therapistPin: hashPin('2468'), caregiverName: 'Ravi', caregiverPhone: '+91 98765 43210' };
    const back = parseBackup(makeBackup({ settings, plan, sessions }))!;
    expect(back.sessions).toHaveLength(sessions.length);
    expect(back.plan?.patientName).toBe(plan.patientName);
    expect(back.settings).toMatchObject({ language: 'kn', therapistPin: hashPin('2468'), caregiverName: 'Ravi', languageChosen: true });
  });

  it('rejects other files and drops damaged sessions', () => {
    expect(parseBackup('hello')).toBeNull();
    expect(parseBackup(JSON.stringify({ app: 'other', v: 1, sessions: [] }))).toBeNull();
    const b = parseBackup(JSON.stringify({ app: 'motionx', v: 1, sessions: [{ id: 'x' }], plan: null, settings: {} }))!;
    expect(b.sessions).toEqual([]);
    expect(b.plan).toBeNull();
  });

  it('names the file by date', () => {
    expect(backupFileName(new Date(2026, 11, 21).getTime())).toBe('motionx-backup-2026-12-21.json');
  });
});

describe('therapist PIN', () => {
  it('hashes the same PIN the same way, different PINs differently', () => {
    expect(hashPin('1234')).toBe(hashPin('1234'));
    expect(hashPin('1234')).not.toBe(hashPin('1235'));
    expect(hashPin('1234')).toMatch(/^[0-9a-f]{8}$/);
  });
});

describe('backup from before the comfort scale was flipped', () => {
  it('converts comfort scores and limits', () => {
    const v1 = JSON.stringify({
      app: 'motionx', v: 1, exportedAt: 1, settings: {},
      plan: { patientName: 'A', level: 1, durationMin: 10, sessionsPerDay: 1, note: '', comfortLimit: 7, progression: { enabled: true, comfortGate: 4 } },
      sessions: [{ id: 'a', startedAt: 1, endedAt: 2, plannedSec: 60, activeSec: 60, level: 1, pattern: 'constant', cycles: 1, endReason: 'completed', mode: 'demo', comfort: 3, note: '' }],
    });
    const b = parseBackup(v1)!;
    expect(b.sessions[0].comfort).toBe(8);
    expect(b.plan).toMatchObject({ comfortLimit: 4, progression: { comfortGate: 7 } });
  });
});
