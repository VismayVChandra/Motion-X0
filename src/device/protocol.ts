import type { Command, ControlSource, DeviceState, Direction, Level } from './types';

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
      return { cmd: msg.cmd };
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
  });
}
