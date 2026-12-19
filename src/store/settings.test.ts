import { describe, expect, it } from 'vitest';
import { createSettingsStore, DEFAULT_SETTINGS, sanitizeSettings, SETTINGS_KEY, type KeyValueStorage } from './settings';

function memoryStorage(initial: Record<string, string> = {}): KeyValueStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => void (data[k] = v) };
}

describe('settings store', () => {
  it('starts with defaults (Demo mode on, patient role)', () => {
    const store = createSettingsStore(memoryStorage());
    expect(store.settings.value).toEqual(DEFAULT_SETTINGS);
    expect(store.settings.value.demoMode).toBe(true);
  });

  it('persists updates and reloads them', () => {
    const storage = memoryStorage();
    createSettingsStore(storage).update({ theme: 'dark', demoMode: false });
    const reloaded = createSettingsStore(storage);
    expect(reloaded.settings.value).toMatchObject({ theme: 'dark', demoMode: false });
  });

  it('survives corrupt stored JSON', () => {
    const store = createSettingsStore(memoryStorage({ [SETTINGS_KEY]: '{oops' }));
    expect(store.settings.value).toEqual(DEFAULT_SETTINGS);
  });

  it('works with no storage at all', () => {
    const store = createSettingsStore(null);
    store.update({ role: 'therapist' });
    expect(store.settings.value.role).toBe('therapist');
  });

  it('rejects invalid values field by field', () => {
    expect(
      sanitizeSettings({ theme: 'neon', demoMode: 'yes', deviceUrl: 'http://x', role: 'admin', language: 'Klingon!', simpleMode: 1, highContrast: 'y', voice: null }),
    ).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings({ theme: 'light', deviceUrl: 'ws://10.0.0.5/ws' })).toMatchObject({
      theme: 'light',
      deviceUrl: 'ws://10.0.0.5/ws',
    });
  });

  it('accepts any locale code, so new language files need no code change', () => {
    expect(sanitizeSettings({ language: 'kn' }).language).toBe('kn');
    expect(sanitizeSettings({ language: 'hi' }).language).toBe('hi');
  });

  it('reset restores defaults', () => {
    const store = createSettingsStore(memoryStorage());
    store.update({ theme: 'dark' });
    store.reset();
    expect(store.settings.value).toEqual(DEFAULT_SETTINGS);
  });
});

describe('Wave 12 settings', () => {
  const memory = (initial: Record<string, string> = {}) => {
    const data = { ...initial };
    return { getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => void (data[k] = v), data };
  };

  it('asks a new install for the language, but not an existing one', async () => {
    const { createSettingsStore, SETTINGS_KEY } = await import('./settings');
    expect(createSettingsStore(memory()).settings.value.languageChosen).toBe(false);
    const old = memory({ [SETTINGS_KEY]: JSON.stringify({ language: 'hi', role: 'patient' }) });
    expect(createSettingsStore(old).settings.value).toMatchObject({ languageChosen: true, language: 'hi' });
  });

  it('with a PIN set, reopens in the patient view; reset keeps the PIN', async () => {
    const { createSettingsStore, hashPin, SETTINGS_KEY } = await import('./settings');
    const pin = hashPin('2468');
    const mem = memory({ [SETTINGS_KEY]: JSON.stringify({ role: 'therapist', therapistPin: pin, languageChosen: true }) });
    const store = createSettingsStore(mem);
    expect(store.settings.value.role).toBe('patient');
    store.update({ theme: 'dark' });
    store.reset();
    expect(store.settings.value).toMatchObject({ therapistPin: pin, theme: 'system', languageChosen: true });
  });

  it('cleans phone numbers', async () => {
    const { cleanPhone } = await import('./settings');
    expect(cleanPhone(' +91 98765-43210 ')).toBe('+91 98765-43210');
    expect(cleanPhone('call 98+76')).toBe('9876');
  });
});
