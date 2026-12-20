import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { flatten, interpolate, LANGUAGES, LOCALES } from './index';
import { AREAS, PROGRAMS } from '../session/programs';

const SRC = join(__dirname, '..');
const en = LOCALES.en.dict;
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

/** All .ts/.tsx source files (excluding tests). */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return /\.tsx?$/.test(name) && !name.includes('.test.') ? [p] : [];
  });
}

/** Keys built at runtime from known values. */
const DYNAMIC_KEYS = [
  ...['mixed_content', 'invalid_address', 'timeout', 'unreachable', 'busy', 'cancelled'].map((c) => `connect.error.${c}`),
  ...['constant', 'warmup', 'intervals', 'sets'].flatMap((p) => ['label', 'short', 'desc'].map((f) => `pattern.${p}.${f}`)),
  ...['steady', 'warmup', 'hold', 'cooldown', 'busy', 'rest', 'set', 'break'].map((p) => `phase.${p}`),
  ...['free', 'easier', 'locked'].flatMap((c) => [`therapist.changes_${c}`, `therapist.changes_${c}Desc`]),
  ...['duration', 'level'].flatMap((k) => [`therapist.prog_${k}`, `therapist.prog_${k}Desc`]),
  ...['forward', 'backward', 'alternate'].map((d) => `therapist.dir_${d}`),
  ...['battery_low', 'stalled', 'overload'].flatMap((f) => [`device.fault_${f}`, `device.fault_${f}Text`]),
  ...['completed', 'ended_early', 'estop'].map((r) => `end.${r}`),
  'level.name1',
  'level.name2',
  'level.name3',
  ...['morning', 'afternoon', 'evening'].flatMap((g) => [`home.${g}`, `home.${g}Name`]),
  ...['test', 'started', 'resumed', 'paused', 'connectionLost', 'slowDown', 'speedUp', 'oneMinute', 'finished', 'ended', 'estop', 'rest', 'nextSet', 'direction', 'resist'].map(
    (v) => `voice.${v}`,
  ),
  ...['nav.home', 'nav.device', 'nav.history', 'nav.settings'],
  ...AREAS.flatMap((a) => [`area.${a.id}.title`, `area.${a.id}.desc`]),
  ...PROGRAMS.flatMap((p) => ['title', 'goal', 'why'].map((f) => `programs.${p.id}.${f}`)),
  ...['forward', 'backward', 'alternate'].map((d) => `programs.motion_${d}`),
  'machine.sendingApp',
  'machine.sendingFirmware',
];

describe('locale files', () => {
  it('English, Hindi and Kannada are installed, English first', () => {
    expect(LANGUAGES.map((l) => l.code).sort()).toEqual(['en', 'hi', 'kn']);
    expect(LANGUAGES[0].code).toBe('en');
    expect(LOCALES.hi.meta).toMatchObject({ name: 'हिन्दी', locale: 'hi-IN' });
    expect(LOCALES.kn.meta).toMatchObject({ name: 'ಕನ್ನಡ', locale: 'kn-IN', speech: 'kn-IN' });
  });

  it.each(Object.keys(LOCALES).filter((c) => c !== 'en'))('%s has exactly the same keys as English', (code) => {
    const dict = LOCALES[code].dict;
    expect(Object.keys(dict).filter((k) => !(k in en))).toEqual([]);
    expect(Object.keys(en).filter((k) => !(k in dict))).toEqual([]);
  });

  it.each(Object.keys(LOCALES).filter((c) => c !== 'en'))('%s keeps the same {placeholders} as English', (code) => {
    const dict = LOCALES[code].dict;
    const bad = Object.keys(en).filter((k) => k in dict && placeholders(en[k]).join() !== placeholders(dict[k]).join());
    expect(bad).toEqual([]);
  });

  it('no string is left empty', () => {
    for (const { dict } of Object.values(LOCALES)) expect(Object.entries(dict).filter(([, v]) => !v.trim())).toEqual([]);
  });

  it('every key used in the code exists in English', () => {
    const used = new Set(DYNAMIC_KEYS);
    for (const file of sourceFiles(SRC)) {
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(/\bt\(\s*'([\w.]+)'/g)) used.add(m[1]);
      for (const m of text.matchAll(/\btn\(\s*'([\w.]+)'/g)) {
        used.add(`${m[1]}.one`);
        used.add(`${m[1]}.other`);
      }
    }
    expect([...used].filter((k) => !(k in en)).sort()).toEqual([]);
  });

  it('wording never claims diagnosis, treatment or cure', () => {
    const banned = /\b(diagnos\w*|treat(s|ment|ing)?|cure[sd]?|heal(s|ing)?|therapy outcome)\b/i;
    const offenders = Object.entries(en).filter(([, v]) => banned.test(v));
    expect(offenders).toEqual([]);
    const hiBanned = /(इलाज|उपचार|निदान|ठीक कर)/;
    expect(Object.entries(LOCALES.hi.dict).filter(([, v]) => hiBanned.test(v))).toEqual([]);
    // treatment, diagnosis, cure
    const knBanned = /(ಚಿಕಿತ್ಸೆ|ರೋಗನಿರ್ಣಯ|ಗುಣಪಡಿಸ)/;
    expect(Object.entries(LOCALES.kn.dict).filter(([, v]) => knBanned.test(v))).toEqual([]);
  });
});

describe('helpers', () => {
  it('flatten turns nested objects into dotted keys and skips _meta', () => {
    expect(flatten({ _meta: { name: 'x' }, a: { b: 'c', d: { e: 'f' } }, g: 'h' })).toEqual({ 'a.b': 'c', 'a.d.e': 'f', g: 'h' });
  });
  it('interpolate fills {placeholders} and leaves unknown ones', () => {
    expect(interpolate('{a} of {b} {c}', { a: 1, b: 'two' })).toBe('1 of two {c}');
  });
});
