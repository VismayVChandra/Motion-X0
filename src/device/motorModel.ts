import {
  BATTERY_CUTOFF_V_PER_CELL,
  BATTERY_WARN_V_PER_CELL,
  batteryPercent,
  HEARTBEAT_TIMEOUT_MS,
  NOMINAL_RPM,
  REVERSE_PAUSE_MS,
} from './protocol';
import type { Command, ControlSource, DeviceState, Direction, FaultCode, Level } from './types';

/** Max output change per second when speeding up (stopped → full takes ≥ 4 s). */
export const RAMP_UP_PER_S = 0.25;
/** Max output change per second when slowing down or stopping (level 3 → stop takes about 3 s). */
export const RAMP_DOWN_PER_S = 0.33;
/** Internal integration step, so long gaps between ticks still apply rules in order. */
const STEP_MS = 50;
const EPS = 1e-6;

export interface MotorModelOptions {
  /** Simulate a hall sensor (rpm) being fitted. Default true. */
  rpmSensor?: boolean;
  /** Simulate an INA219 (current) being fitted. Default true. */
  currentSensor?: boolean;
}

const outputFor = (level: Level) => level / 3;

/**
 * Pure model of the firmware safety rules (docs/protocol.md). Time is passed in, so it is
 * deterministic and testable. The ESP32 sketch implements the same rules.
 */
export class MotorModel {
  private output = 0; // 0..1 motor output
  private target: Level = 0;
  private fault: FaultCode | null = null;
  private source: ControlSource = 'none';
  private dir: Direction = 'fwd';
  private targetDir: Direction = 'fwd';
  /** When the output last reached zero (reversing needs REVERSE_PAUSE_MS of standstill). */
  private stoppedSince: number;
  private maxLevel: 1 | 2 | 3 = 3;
  private maxMin = 60;
  /** Simulated 3S pack (Demo mode): starts well charged, drains slowly while the motor runs. */
  private batteryV = 12.1;
  private batteryBelowSince: number | null = null;
  private batteryOkSince: number | null = null;
  private lastAppMsgAt: number;
  private lastTickAt: number;
  private readonly rpmSensor: boolean;
  private readonly currentSensor: boolean;

  constructor(now: number, options: MotorModelOptions = {}) {
    // Boots stopped.
    this.lastAppMsgAt = now;
    this.lastTickAt = now;
    this.stoppedSince = now;
    this.rpmSensor = options.rpmSensor ?? true;
    this.currentSensor = options.currentSensor ?? true;
  }

  /** Apply a command. `source` is 'app' for WebSocket commands, 'ir' for the remote. */
  command(cmd: Command, now: number, source: 'app' | 'ir' | 'keypad' = 'app'): void {
    this.tick(now);
    if (source === 'app') this.lastAppMsgAt = now; // every valid app message is a heartbeat

    switch (cmd.cmd) {
      case 'ping':
        return;
      case 'estop':
        this.output = 0;
        this.target = 0;
        this.fault = 'estop';
        return;
      case 'stop':
        this.target = 0;
        return;
      case 'reset':
        if (this.output <= EPS && this.fault !== null) this.fault = null;
        return;
      case 'set_limits':
        this.maxLevel = cmd.max_level;
        this.maxMin = cmd.max_min;
        if (this.target > this.maxLevel) this.target = this.maxLevel; // a lower limit applies at once
        return;
      case 'set_speed': {
        if (cmd.level === 0) {
          this.target = 0;
          return;
        }
        if (this.fault === 'estop' || this.fault === 'battery_low') return; // latched / battery too low
        // After a jam stop, a deliberate new speed request (someone checked the machine) clears it.
        if (this.fault === 'stalled') this.fault = null;
        // A deliberate new speed request (app back online, or the IR remote at the machine)
        // clears a heartbeat timeout. The e-stop latch above is never cleared this way.
        if (this.fault === 'heartbeat_timeout') this.fault = null;
        if (this.fault !== null) return;
        this.target = Math.min(cmd.level, this.maxLevel) as Level; // the machine's limit, whoever asks
        if (cmd.dir) this.targetDir = cmd.dir; // no dir (IR remote, older app): keep the direction
        this.source = source;
        return;
      }
    }
  }

  /** Advance time to `now`, applying ramps and the heartbeat timeout in small steps. */
  tick(now: number): void {
    while (this.lastTickAt < now) {
      const dt = Math.min(STEP_MS, now - this.lastTickAt);
      this.lastTickAt += dt;
      this.step(dt, this.lastTickAt);
    }
  }

  /** Demo tools: set the simulated battery voltage (e.g. 9.6 V to show the low-battery stop). */
  setBatteryV(v: number, now: number): void {
    this.tick(now);
    this.batteryV = v;
  }

  /** Demo tools: the crank is blocked. Like the firmware's jam stop: output cut at once. */
  simulateJam(now: number): void {
    this.tick(now);
    if (this.output <= EPS || this.fault !== null) return;
    this.output = 0;
    this.target = 0;
    this.fault = 'stalled';
  }

  private batteryRules(at: number): void {
    if (this.output > EPS) this.batteryV = Math.max(9.0, this.batteryV - 0.00000025 * 50); // slow drain
    const cutoff = BATTERY_CUTOFF_V_PER_CELL * 3;
    const warn = BATTERY_WARN_V_PER_CELL * 3;
    if (this.batteryV < cutoff) {
      this.batteryBelowSince ??= at;
      if (at - this.batteryBelowSince >= 3000 && this.fault !== 'battery_low' && this.fault !== 'estop') {
        this.target = 0;
        this.fault = 'battery_low';
      }
    } else this.batteryBelowSince = null;
    if (this.fault === 'battery_low') {
      if (this.batteryV >= warn && this.output <= EPS) {
        this.batteryOkSince ??= at;
        if (at - this.batteryOkSince >= 5000) this.fault = null;
      } else this.batteryOkSince = null;
    }
  }

  private step(dtMs: number, at: number): void {
    this.batteryRules(at);
    const active = this.output > EPS || this.target > 0;
    if (this.source === 'app' && active && this.fault === null && at - this.lastAppMsgAt > HEARTBEAT_TIMEOUT_MS) {
      this.target = 0;
      this.fault = 'heartbeat_timeout';
    }
    // Reversing: ramp down to zero, stay stopped for REVERSE_PAUSE_MS, then turn the other way.
    let goal = outputFor(this.target);
    if (this.targetDir !== this.dir) {
      goal = 0;
      if (this.output <= EPS && at - this.stoppedSince >= REVERSE_PAUSE_MS) this.dir = this.targetDir;
    }
    if (this.output < goal) {
      this.output = Math.min(goal, this.output + (RAMP_UP_PER_S * dtMs) / 1000);
    } else if (this.output > goal) {
      this.output = Math.max(goal, this.output - (RAMP_DOWN_PER_S * dtMs) / 1000);
    }
    if (this.output <= EPS) {
      if (this.output > 0 || this.wasRunning) this.stoppedSince = at;
      this.output = 0;
    }
    this.wasRunning = this.output > EPS;
  }

  private wasRunning = false;

  /** Longest keypad timer the machine accepts (minutes). */
  getMaxMin(): number {
    return this.maxMin;
  }

  /** Level actually reached: rounds toward where the output came from while ramping. */
  private reachedLevel(): Level {
    const scaled = this.output * 3;
    const goal = this.targetDir !== this.dir ? 0 : outputFor(this.target);
    const lvl = this.output >= goal ? Math.ceil(scaled - EPS) : Math.floor(scaled + EPS);
    return Math.max(0, Math.min(3, lvl)) as Level;
  }

  /** Piecewise-linear rpm between the nominal per-level values. */
  private rpm(): number {
    const scaled = this.output * 3;
    const lo = Math.min(2, Math.floor(scaled)) as Level;
    const hi = (lo + 1) as Level;
    const frac = scaled - lo;
    return NOMINAL_RPM[lo] + (NOMINAL_RPM[hi] - NOMINAL_RPM[lo]) * frac;
  }

  getOutput(): number {
    return this.output;
  }

  getState(): DeviceState {
    const running = this.output > EPS;
    return {
      level: this.reachedLevel(),
      targetLevel: this.target,
      running,
      rpm: this.rpmSensor ? Math.round(this.rpm() * 10) / 10 : null,
      current: this.currentSensor ? Math.round((running ? 0.3 + this.output * 1.5 : 0.05) * 100) / 100 : null,
      fault: this.fault,
      source: this.source,
      dir: this.dir,
      targetDir: this.targetDir,
      maxLevel: this.maxLevel,
      batteryV: Math.round(this.batteryV * 10) / 10,
      batteryPct: batteryPercent(this.batteryV, 3),
      batteryLow: this.batteryV < BATTERY_WARN_V_PER_CELL * 3,
    };
  }
}
