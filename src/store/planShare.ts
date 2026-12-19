import { deviceAppUrl, isServedByDevice } from '../device/url';
import { sanitizePlan, upgradeLegacyPlan, type Plan, type PlanInput } from './plan';

/**
 * Version of the share format, so later apps can still read today's links.
 * v2: values only, in SHARED_KEYS order (half the size of v1, so the QR code is easier to scan).
 */
const SHARE_VERSION = 3; // v3: comfort scale with 10 = very comfortable (v1/v2 links are converted)

/** The fields a shared prescription carries (dates are set by the receiving app). */
const SHARED_KEYS = [
  'patientName',
  'level',
  'durationMin',
  'sessionsPerDay',
  'note',
  'pattern',
  'sets',
  'maxLevel',
  'changes',
  'comfortLimit',
  'days',
  'progression',
  'painCheck',
  'painLimit',
  'direction',
  'alternateMin',
  'programId',
] as const;

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(s: string): string | null {
  try {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
    return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}

/** Pack a plan into a short URL-safe string. */
export function encodePlanShare(plan: Plan): string {
  const s = plan.sets;
  const p = plan.progression;
  const values = SHARED_KEYS.map((k) => {
    if (k === 'sets') return [s.count, s.workSec, s.restSec];
    if (k === 'progression') return [p.enabled ? 1 : 0, p.everyDays, p.increase === 'level' ? 1 : 0, p.comfortGate];
    if (k === 'days') return plan.days.map((d) => (d ? 1 : 0)).join('');
    if (k === 'painCheck') return plan.painCheck ? 1 : 0;
    return plan[k];
  });
  return toBase64Url(JSON.stringify([SHARE_VERSION, ...values]));
}

/** v2 array → the object sanitizePlan reads. */
function unpack(arr: unknown[]): Record<string, unknown> | null {
  // Links made before programId was added are one value shorter.
  if ((arr[0] !== SHARE_VERSION && arr[0] !== 2) || (arr.length !== SHARED_KEYS.length + 1 && arr.length !== SHARED_KEYS.length)) return null;
  const o: Record<string, unknown> = { v: arr[0] };
  SHARED_KEYS.forEach((k, i) => (o[k] = arr[i + 1]));
  const sets = o.sets as unknown[];
  if (Array.isArray(sets)) o.sets = { count: sets[0], workSec: sets[1], restSec: sets[2] };
  const pr = o.progression as unknown[];
  if (Array.isArray(pr)) o.progression = { enabled: pr[0] === 1, everyDays: pr[1], increase: pr[2] === 1 ? 'level' : 'duration', comfortGate: pr[3] };
  if (typeof o.days === 'string') o.days = [...(o.days as string)].map((c) => c === '1');
  o.painCheck = o.painCheck === 1;
  return o;
}

/** Read a shared prescription. Returns null if the link is damaged or not a plan. */
export function decodePlanShare(payload: string): PlanInput | null {
  if (!payload || payload.length > 4000) return null;
  const text = fromBase64Url(payload);
  if (!text) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  let fields: unknown = null;
  if (Array.isArray(raw)) fields = unpack(raw);
  else if (raw && typeof raw === 'object' && (raw as { v?: unknown }).v === 1) fields = raw; // v1 links
  if (!fields) return null;
  // Links made before the comfort scale was flipped carry old-scale limits.
  if ((fields as { v?: unknown }).v !== SHARE_VERSION) fields = upgradeLegacyPlan(fields);
  const plan = sanitizePlan(fields); // validates every field, like a stored plan
  if (!plan) return null;
  const input: Record<string, unknown> = {};
  for (const k of SHARED_KEYS) input[k] = plan[k];
  return input as unknown as PlanInput;
}

/**
 * Link that opens the prescription in the app served by the machine (the patient joins the
 * MOTION-X Wi-Fi first). From the machine's own page, its address; elsewhere (e.g. the web
 * build) the device address from Settings.
 */
export function planShareUrl(plan: Plan, deviceWsUrl: string): string {
  const base =
    typeof location !== 'undefined' && isServedByDevice(deviceWsUrl)
      ? `${location.origin}/`
      : (deviceAppUrl(deviceWsUrl) ?? 'http://192.168.4.1/');
  return `${base}#/import/${encodePlanShare(plan)}`;
}
