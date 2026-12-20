import type { Calibration, Command, ControlSource, DeviceState, Direction, Level } from './types';

export const PROTOCOL_VERSION = 1;
export const DEFAULT_DEVICE_URL = 'ws://192.168.4.1/ws';

/** App sends a heartbeat this often while a session runs. */
export const HEARTBEAT_INTERVAL_MS = 500;
/** Device stops the motor after this much silence; app shows "connection lost" after the same. */
export const HEARTBEAT_TIMEOUT_MS = 2000;

/** Before reversing, the motor must be stopped for this long. */
export const REVERSE_PAUSE_MS = 1000;
export const LIMIT_MAX_MIN = 60;

/** Battery rules shared with the firmware (config.h). */
export const BATTERY_WARN_V_PER_CELL = 3.5;
export const BATTERY_CUTOFF_V_PER_CELL = 3.3;

/** LiPo charge estimate from resting voltage, the same table as the firmware. */
export function batteryPercent(v: number, cells: number): number {
  const V = [3.3, 3.6, 3.7, 3.75, 3.8, 3.85, 3.95, 4.1, 4.2];
  const P = [0, 10, 25, 40, 55, 65, 80, 95, 100];
  const c = v / cells;
  if (c <= V[0]) return 0;
  for (let i = 1; i < V.length; i++) {
    if (c <= V[i]) return Math.round(P[i - 1] + ((P[i] - P[i - 1]) * (c - V[i - 1])) / (V[i] - V[i - 1]));
  }
  return 100;
}

// ---------- Calibration (same values and rules as firmware config.h / calibrationValid) ----------
/** ESC pulse for stop, and the hard limits the firmware never goes beyond. */
export const ESC_STOP_US = 1500;
export const ESC_MAX_US = 1640;
export const ESC_MIN_US = 1360;
/** How fast the firmware lets the calibration pulse change. */
export const CAL_SLEW_US_PER_S = 60;
/** Factory values (config.h). */
export const FACTORY_CALIBRATION: Calibration = { fwd: [1600, 1615, 1625], rev: [1400, 1385, 1375], db: [65, 65], custom: false };

type Triple = [number, number, number];
const isTriple = (v: unknown): v is Triple => Array.isArray(v) && v.length === 3 && v.every((x) => Number.isInteger(x));

/**
 * The rules a calibration must meet: forward stop < start < Gentle < Steady < Brisk <= ceiling;
 * backward the mirror image down to the floor. The start is 5..150 µs from stop.
 * `reversible: false` skips the backward checks (one-way ESC).
 */
export function validCalibration(c: Pick<Calibration, 'fwd' | 'rev' | 'db'>, reversible = true): boolean {
  const [f1, f2, f3] = c.fwd;
  const [r1, r2, r3] = c.rev;
  const [dbF, dbR] = c.db;
  if (!(dbF >= 5 && dbF <= 150 && f1 >= ESC_STOP_US + dbF)) return false;
  if (!(f1 < f2 && f2 < f3 && f3 <= ESC_MAX_US)) return false;
  if (!reversible) return true;
  if (!(dbR >= 5 && dbR <= 150 && r1 <= ESC_STOP_US - dbR)) return false;
  return r1 > r2 && r2 > r3 && r3 >= ESC_MIN_US;
}

function parseCalibration(v: unknown): Calibration | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (!isTriple(o.fwd) || !isTriple(o.rev) || !Array.isArray(o.db) || o.db.length !== 2 || !o.db.every((x) => Number.isInteger(x))) return null;
  return { fwd: o.fwd, rev: o.rev, db: [o.db[0] as number, o.db[1] as number], custom: o.custom === true };
}

export const isDirection = (v: unknown): v is Direction => v === 'fwd' || v === 'rev';
const isMaxLevel = (v: unknown): v is 1 | 2 | 3 => v === 1 || v === 2 || v === 3;

/** Nominal crank rpm per level. Simulator model and cycle-count fallback when rpm is null. */
export const NOMINAL_RPM: Readonly<Record<Level, number>> = { 0: 0, 1: 15, 2: 25, 3: 35 };

export function isLevel(value: unknown): value is Level {
  return value === 0 || value === 1 || value === 2 || value === 3;
}

export function encodeCommand(command: Command): string {
  return JSON.stringify(command);
}

function tryParse(raw: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(raw);
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Device-side parsing (used by SimDevice; mirrors the firmware). Returns null for invalid input. */
export function parseCommand(raw: string): Command | null {
  const msg = tryParse(raw);
  if (!msg) return null;
  switch (msg.cmd) {
    case 'set_speed':
      if (!isLevel(msg.level)) return null;
      if (msg.dir !== undefined && !isDirection(msg.dir)) return null;
      return msg.dir ? { cmd: 'set_speed', level: msg.level, dir: msg.dir } : { cmd: 'set_speed', level: msg.level };
    case 'set_limits': {
      const min = msg.max_min;
      if (!isMaxLevel(msg.max_level) || typeof min !== 'number' || !Number.isInteger(min) || min < 1 || min > LIMIT_MAX_MIN) return null;
      return { cmd: 'set_limits', max_level: msg.max_level, max_min: min };
    }
    case 'stop':
    case 'estop':
    case 'reset':
    case 'ping':
    case 'cal_start':
    case 'cal_end':
    case 'cal_reset':
      return { cmd: msg.cmd };
    case 'set_sensors': {
      const out: Command = { cmd: 'set_sensors' };
      if (typeof msg.speed === 'boolean') out.speed = msg.speed;
      if (typeof msg.resist === 'boolean') out.resist = msg.resist;
      return out;
    }
    case 'cal_pulse':
      if (typeof msg.us !== 'number' || !Number.isInteger(msg.us) || msg.us < 1000 || msg.us > 2000) return null;
      return { cmd: 'cal_pulse', us: msg.us };
    case 'cal_save': {
      const db = msg.db;
      if (!isTriple(msg.fwd) || !isTriple(msg.rev) || !Array.isArray(db) || db.length !== 2 || !db.every((x) => Number.isInteger(x))) return null;
      return { cmd: 'cal_save', fwd: msg.fwd, rev: msg.rev, db: [db[0] as number, db[1] as number] };
    }
    default:
      return null;
  }
}

function numberOrNull(value: unknown): number | null | undefined {
  if (value === null) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return undefined; // invalid
}

function isSource(value: unknown): value is ControlSource {
  return value === 'app' || value === 'ir' || value === 'keypad' || value === 'none';
}

/**
 * Parse a device → app message. Returns null for anything that is not a valid `state`.
 * Optional v1 fields (`v`, `target_level`, `source`) may be missing for simpler firmware.
 */
export function parseDeviceMessage(raw: string): DeviceState | null {
  const msg = tryParse(raw);
  if (!msg || msg.type !== 'state') return null;
  if (!isLevel(msg.level) || typeof msg.running !== 'boolean') return null;

  const rpm = numberOrNull(msg.rpm ?? null);
  const current = numberOrNull(msg.current ?? null);
  if (rpm === undefined || current === undefined) return null;

  const fault = msg.fault ?? null;
  if (fault !== null && typeof fault !== 'string') return null;

  let targetLevel: Level = msg.level;
  if (msg.target_level !== undefined) {
    if (!isLevel(msg.target_level)) return null;
    targetLevel = msg.target_level;
  }

  return {
    level: msg.level,
    targetLevel,
    running: msg.running,
    rpm,
    current,
    fault: fault === '' ? null : fault,
    source: isSource(msg.source) ? msg.source : 'none',
    // Firmware before Wave 9 has no direction or limits: forward only, no limit.
    dir: isDirection(msg.dir) ? msg.dir : 'fwd',
    targetDir: isDirection(msg.target_dir) ? msg.target_dir : isDirection(msg.dir) ? msg.dir : 'fwd',
    maxLevel: isMaxLevel(msg.max_level) ? msg.max_level : 3,
    batteryV: typeof msg.battery_v === 'number' && Number.isFinite(msg.battery_v) ? msg.battery_v : null,
    batteryPct:
      typeof msg.battery_pct === 'number' && msg.battery_pct >= 0 && msg.battery_pct <= 100 ? Math.round(msg.battery_pct) : null,
    batteryLow: msg.battery_low === true,
    fw: typeof msg.fw === 'string' && msg.fw.length <= 20 ? msg.fw : null,
    // Firmware before 0.10 does not say; the prototype's ESC is bidirectional.
    reversible: msg.reversible !== false,
    calActive: msg.cal_active === true,
    calUs: msg.cal_active === true && typeof msg.cal_us === 'number' && Number.isFinite(msg.cal_us) ? Math.round(msg.cal_us) : null,
    calib: parseCalibration(msg.cal),
    sensors:
      msg.sensors && typeof msg.sensors === 'object'
        ? {
            speed: (msg.sensors as Record<string, unknown>).speed === true,
            current: (msg.sensors as Record<string, unknown>).current === true,
            resist: (msg.sensors as Record<string, unknown>).resist === true,
          }
        : null,
    pulses: typeof msg.pulses === 'number' && Number.isInteger(msg.pulses) && msg.pulses >= 0 ? msg.pulses : null,
    resistN: typeof msg.resist_n === 'number' && Number.isInteger(msg.resist_n) && msg.resist_n >= 0 ? msg.resist_n : null,
  };
}

/** Device-side encoding (used by SimDevice; mirrors the firmware). */
export function encodeState(state: DeviceState): string {
  return JSON.stringify({
    type: 'state',
    v: PROTOCOL_VERSION,
    level: state.level,
    target_level: state.targetLevel,
    running: state.running,
    rpm: state.rpm,
    current: state.current,
    fault: state.fault,
    source: state.source,
    dir: state.dir,
    target_dir: state.targetDir,
    max_level: state.maxLevel,
    battery_v: state.batteryV,
    battery_pct: state.batteryPct,
    battery_low: state.batteryLow,
    fw: state.fw,
    reversible: state.reversible,
    cal_active: state.calActive,
    cal_us: state.calUs,
    cal: state.calib,
    sensors: state.sensors,
    pulses: state.pulses,
    resist_n: state.resistN,
  });
}
