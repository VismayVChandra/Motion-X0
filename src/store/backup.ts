import { sanitizePlan, upgradeLegacyPlan, type Plan } from './plan';
import { flipComfort, sanitizeRecord, type SessionRecord } from './sessions';
import { sanitizeSettings, type Settings } from './settings';

/** Backup file format. Validated on restore like stored data, so a damaged file cannot break the app. */
const BACKUP_APP = 'motionx';
const BACKUP_VERSION = 2; // v2: comfort scale with 10 = very comfortable (v1 files are converted)
export const MAX_BACKUP_BYTES = 5_000_000;

export interface Backup {
  exportedAt: number;
  settings: Settings;
  plan: Plan | null;
  sessions: SessionRecord[];
}

export function makeBackup(data: Omit<Backup, 'exportedAt'>, now = Date.now()): string {
  return JSON.stringify({ app: BACKUP_APP, v: BACKUP_VERSION, exportedAt: now, ...data });
}

/** Read a backup file. Returns null if it is not a MOTION-X backup; drops any invalid session. */
export function parseBackup(text: string): Backup | null {
  if (text.length > MAX_BACKUP_BYTES) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r.app !== BACKUP_APP || (r.v !== BACKUP_VERSION && r.v !== 1) || !Array.isArray(r.sessions)) return null;
  const legacy = r.v === 1;
  let sessions = r.sessions.map(sanitizeRecord).filter((s): s is SessionRecord => s !== null);
  if (legacy) sessions = sessions.map((s) => (s.comfort === null ? s : { ...s, comfort: flipComfort(s.comfort) }));
  const settings = sanitizeSettings(r.settings);
  settings.languageChosen = true; // a restored phone is not a first open
  return {
    exportedAt: typeof r.exportedAt === 'number' ? r.exportedAt : 0,
    settings,
    plan: r.plan ? sanitizePlan(legacy ? upgradeLegacyPlan(r.plan) : r.plan) : null,
    sessions,
  };
}

/** File name with the date, e.g. motionx-backup-2026-12-21.json */
export function backupFileName(now = Date.now()): string {
  const d = new Date(now);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `motionx-backup-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.json`;
}

/** Download a text file (works on the machine's http:// page too). */
export function downloadText(name: string, text: string, type = 'application/json'): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
