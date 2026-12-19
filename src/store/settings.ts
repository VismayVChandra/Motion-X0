import { signal, type Signal } from '@preact/signals';
import { DEFAULT_DEVICE_URL } from '../device/protocol';

export type ThemePref = 'system' | 'light' | 'dark';
export type Role = 'patient' | 'therapist';
/** Locale code; any file in src/i18n/locales (en, hi, kn, ...). */
export type Language = string;

export interface Settings {
  theme: ThemePref;
  /** Use the simulated device instead of the real one. */
  demoMode: boolean;
  deviceUrl: string;
  role: Role;
  language: Language;
  /** One screen with a timer and huge Start/Stop buttons. */
  simpleMode: boolean;
  /** Stronger text and border contrast. */
  highContrast: boolean;
  /** Spoken prompts (session started, slowing down, finished). */
  voice: boolean;
  /** The quick-start card on Home has been dismissed. */
  guideSeen: boolean;
  /** The language was chosen on first open (new installs ask once). */
  languageChosen: boolean;
  /** Hash of the therapist PIN, or '' for none. Guards the therapist view; a deterrent, not security. */
  therapistPin: string;
  /** Caregiver or family member to call from the session screens. */
  caregiverName: string;
  caregiverPhone: string;
}

/**
 * The machine's own copy of the app talks to the machine it was opened from: http://192.168.4.1 on
 * the MOTION-X Wi-Fi, or the machine's address on a home Wi-Fi / phone hotspot it joined.
 */
function servedDeviceUrl(): string {
  if (import.meta.env.VITE_DEVICE_BUILD !== '1' || typeof location === 'undefined') return DEFAULT_DEVICE_URL;
  return location.protocol === 'http:' && location.host ? `ws://${location.host}/ws` : DEFAULT_DEVICE_URL;
}

export const DEFAULT_SETTINGS: Readonly<Settings> = {
  theme: 'system',
  // Device build (served by the ESP32) starts in real mode; web/dev builds start in Demo mode.
  demoMode: import.meta.env.VITE_DEVICE_BUILD !== '1',
  deviceUrl: servedDeviceUrl(),
  role: 'patient',
  language: 'en',
  simpleMode: false,
  highContrast: false,
  voice: false,
  guideSeen: false,
  languageChosen: false,
  therapistPin: '',
  caregiverName: '',
  caregiverPhone: '',
};

/** Keep only what a phone dialler accepts: digits, + at the start, spaces and dashes. */
export function cleanPhone(v: string): string {
  const s = v.replace(/[^\d+\s-]/g, '').trim().slice(0, 20);
  return s.replace(/(?!^)\+/g, '');
}

/**
 * Hash a PIN for storage (FNV-1a). The browser's crypto API is unavailable on the machine's
 * http:// page, and the PIN only keeps patients out of the therapist view by accident.
 */
export function hashPin(pin: string): string {
  let h = 0x811c9dc5;
  for (const c of `motionx:${pin}`) {
    h ^= c.charCodeAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export const isValidPin = (pin: string) => /^\d{4,6}$/.test(pin);

export const SETTINGS_KEY = 'motionx.settings.v1';

/** Minimal Storage subset so tests can pass an in-memory store. */
export type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem'>;

const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(value as T) ? (value as T) : fallback;

/** Validate untrusted stored data field by field, falling back to defaults. */
export function sanitizeSettings(raw: unknown): Settings {
  const r = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    theme: pick(r.theme, ['system', 'light', 'dark'] as const, DEFAULT_SETTINGS.theme),
    demoMode: typeof r.demoMode === 'boolean' ? r.demoMode : DEFAULT_SETTINGS.demoMode,
    deviceUrl:
      typeof r.deviceUrl === 'string' && /^wss?:\/\/.+/.test(r.deviceUrl) ? r.deviceUrl : DEFAULT_SETTINGS.deviceUrl,
    role: pick(r.role, ['patient', 'therapist'] as const, DEFAULT_SETTINGS.role),
    language: typeof r.language === 'string' && /^[a-z]{2,3}$/.test(r.language) ? r.language : DEFAULT_SETTINGS.language,
    simpleMode: typeof r.simpleMode === 'boolean' ? r.simpleMode : DEFAULT_SETTINGS.simpleMode,
    highContrast: typeof r.highContrast === 'boolean' ? r.highContrast : DEFAULT_SETTINGS.highContrast,
    voice: typeof r.voice === 'boolean' ? r.voice : DEFAULT_SETTINGS.voice,
    guideSeen: typeof r.guideSeen === 'boolean' ? r.guideSeen : DEFAULT_SETTINGS.guideSeen,
    languageChosen: typeof r.languageChosen === 'boolean' ? r.languageChosen : DEFAULT_SETTINGS.languageChosen,
    therapistPin: typeof r.therapistPin === 'string' && /^[0-9a-f]{8}$/.test(r.therapistPin) ? r.therapistPin : '',
    caregiverName: typeof r.caregiverName === 'string' ? r.caregiverName.trim().slice(0, 40) : '',
    caregiverPhone: typeof r.caregiverPhone === 'string' ? cleanPhone(r.caregiverPhone) : '',
  };
}

export interface SettingsStore {
  readonly settings: Signal<Settings>;
  update(patch: Partial<Settings>): void;
  reset(): void;
}

function safeStorage(): KeyValueStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null; // blocked storage (private mode, policies)
  }
}

export function createSettingsStore(storage: KeyValueStorage | null = safeStorage()): SettingsStore {
  let initial: Settings = { ...DEFAULT_SETTINGS };
  try {
    const raw = storage?.getItem(SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      initial = sanitizeSettings(parsed);
      // Installs from before the first-run language screen already use the app: do not ask them.
      if (parsed && typeof parsed === 'object' && !('languageChosen' in parsed)) initial.languageChosen = true;
    }
  } catch {
    // corrupt JSON → defaults
  }
  // With a PIN set, the app always reopens in the patient view.
  if (initial.therapistPin && initial.role === 'therapist') initial.role = 'patient';
  const settings = signal<Settings>(initial);

  const persist = () => {
    try {
      storage?.setItem(SETTINGS_KEY, JSON.stringify(settings.value));
    } catch {
      // storage full or blocked: keep working in memory
    }
  };

  return {
    settings,
    update(patch) {
      settings.value = sanitizeSettings({ ...settings.value, ...patch });
      persist();
    },
    reset() {
      // Resetting display settings must not remove the therapist PIN or ask for the language again.
      const keep = { therapistPin: settings.value.therapistPin, languageChosen: settings.value.languageChosen };
      settings.value = { ...DEFAULT_SETTINGS, ...keep };
      persist();
    },
  };
}

/** App-wide singleton. */
export const settingsStore = createSettingsStore();
