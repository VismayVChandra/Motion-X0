import {
  BATTERY_CUTOFF_V_PER_CELL,
  BATTERY_WARN_V_PER_CELL,
  batteryPercent,
  CAL_SLEW_US_PER_S,
  ESC_MAX_US,
  ESC_MIN_US,
  ESC_STOP_US,
  FACTORY_CALIBRATION,
  HEARTBEAT_TIMEOUT_MS,
  NOMINAL_RPM,
  REVERSE_PAUSE_MS,
  validCalibration,
} from './protocol';
import { LATEST_FIRMWARE } from './firmware';
import type { Calibration, Command, ControlSource, DeviceState, Direction, FaultCode, Level } from './types';

/** Resistance detection and current limit: same values as firmware config.h. */
export const RESIST = { factor: 1.6, marginA: 0.3, softMs: 400, stopMs: 2000, learnMs: 1000, learnN: 20, limitA: 3.0, limitMs: 300 } as const;
const SAMPLE_MS = 100;

/** The simulated motor's real dead zone (µs from stop), so the calibration wizard can find it. */
export const SIM_DEADBAND_US = { fwd: 62, rev: 60 } as const;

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
  /** Bidirectional ESC. Default true. */
  reversible?: boolean;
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
  private readonly reversible: boolean;
  private cal: Calibration = { ...FACTORY_CALIBRATION, fwd: [...FACTORY_CALIBRATION.fwd], rev: [...FACTORY_CALIBRATION.rev], db: [...FACTORY_CALIBRATION.db] };
  /** Sensor switches (firmware: NVS) and the resistance detector's state (firmware: rs). */
  private speedOn: boolean;
  private resistOn = true;
  private pulses = 0;
  private extraA = 0;
  private extraUntil = 0;
  private rs = { base: [[0, 0, 0, 0], [0, 0, 0, 0]], n: [[0, 0, 0, 0], [0, 0, 0, 0]], steadySince: 0, overSince: 0, limitSince: 0, soft: false, events: 0, lastAt: 0 };
  /** Calibration mode, like the firmware's calRun. */
  private calRun = { active: false, exiting: false, target: ESC_STOP_US, out: ESC_STOP_US, side: 0, stoppedSince: 0 };

  constructor(now: number, options: MotorModelOptions = {}) {
    // Boots stopped.
    this.lastAppMsgAt = now;
    this.lastTickAt = now;
    this.stoppedSince = now;
    this.rpmSensor = options.rpmSensor ?? true;
    this.currentSensor = options.currentSensor ?? true;
    this.reversible = options.reversible ?? true;
    this.speedOn = this.rpmSensor;
  }

  private calAbort(): void {
    if (!this.calRun.active) return;
    this.calRun = { ...this.calRun, active: false, exiting: false, target: ESC_STOP_US, out: ESC_STOP_US };
  }

  /** Apply a command. `source` is 'app' for WebSocket commands, 'ir' for the remote. */
  command(cmd: Command, now: number, source: 'app' | 'ir' | 'keypad' = 'app'): void {
    this.tick(now);
    if (source === 'app') this.lastAppMsgAt = now; // every valid app message is a heartbeat

    switch (cmd.cmd) {
      case 'ping':
        return;
      case 'estop':
        this.calAbort();
        this.output = 0;
        this.target = 0;
        this.fault = 'estop';
        return;
      case 'stop':
        this.calAbort(); // stop always wins, calibration too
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
          this.calAbort();
          this.target = 0;
          return;
        }
        if (this.calRun.active) return; // calibrating: speed keys do nothing
        if (this.fault === 'estop' || this.fault === 'battery_low') return; // latched / battery too low
        // After a jam or resistance stop, a deliberate new speed request (someone checked) clears it.
        if (this.fault === 'stalled' || this.fault === 'overload') this.fault = null;
        // A deliberate new speed request (app back online, or the IR remote at the machine)
        // clears a heartbeat timeout. The e-stop latch above is never cleared this way.
        if (this.fault === 'heartbeat_timeout') this.fault = null;
        if (this.fault !== null) return;
        this.target = Math.min(cmd.level, this.maxLevel) as Level; // the machine's limit, whoever asks
        if (cmd.dir) this.targetDir = cmd.dir; // no dir (IR remote, older app): keep the direction
        this.source = source;
        return;
      }
      case 'set_sensors':
        if (cmd.speed !== undefined) this.speedOn = cmd.speed && this.rpmSensor;
        if (cmd.resist !== undefined) this.resistOn = cmd.resist;
        return;
      case 'cal_start':
        if (source !== 'app' || this.calRun.active || this.output > EPS || this.target > 0 || this.fault !== null) return;
        this.calRun = { active: true, exiting: false, target: ESC_STOP_US, out: ESC_STOP_US, side: 0, stoppedSince: now };
        this.source = 'app';
        return;
      case 'cal_pulse': {
        if (!this.calRun.active || this.calRun.exiting) return;
        const lo = this.reversible ? ESC_MIN_US : ESC_STOP_US;
        this.calRun.target = Math.max(lo, Math.min(ESC_MAX_US, cmd.us));
        return;
      }
      case 'cal_save':
        if (!this.calRun.active || this.calRun.exiting || !validCalibration(cmd, this.reversible)) return;
        this.cal = { fwd: [...cmd.fwd], rev: this.reversible ? [...cmd.rev] : this.cal.rev, db: [cmd.db[0], this.reversible ? cmd.db[1] : this.cal.db[1]], custom: true };
        this.calRun.target = ESC_STOP_US;
        this.calRun.exiting = true;
        return;
      case 'cal_end':
        if (!this.calRun.active) return;
        this.calRun.target = ESC_STOP_US;
        this.calRun.exiting = true;
        return;
      case 'cal_reset':
        if (this.calRun.active || this.output > EPS || this.target > 0) return;
        this.cal = { ...FACTORY_CALIBRATION, fwd: [...FACTORY_CALIBRATION.fwd], rev: [...FACTORY_CALIBRATION.rev], db: [...FACTORY_CALIBRATION.db] };
        return;
    }
  }

  /** Calibration step: slew toward the target, through stop with a pause before reversing. */
  private calStep(dtMs: number, at: number): void {
    const r = this.calRun;
    if (this.fault !== null) return this.calAbort();
    if (at - this.lastAppMsgAt > HEARTBEAT_TIMEOUT_MS) {
      this.calAbort();
      this.fault = 'heartbeat_timeout';
      return;
    }
    const want = Math.sign(r.target - ESC_STOP_US);
    const have = Math.abs(r.out - ESC_STOP_US) < 0.25 ? 0 : Math.sign(r.out - ESC_STOP_US);
    let goal = r.target;
    if (have !== 0 && want !== have) goal = ESC_STOP_US;
    if (have === 0 && want !== 0 && r.side !== 0 && want !== r.side && at - r.stoppedSince < REVERSE_PAUSE_MS) goal = ESC_STOP_US;
    const step = (CAL_SLEW_US_PER_S * dtMs) / 1000;
    const before = r.out;
    r.out = r.out < goal ? Math.min(goal, r.out + step) : Math.max(goal, r.out - step);
    if (Math.abs(r.out - ESC_STOP_US) < 0.25) {
      if (Math.abs(before - ESC_STOP_US) >= 0.25) r.stoppedSince = at;
      r.out = ESC_STOP_US;
    } else r.side = Math.sign(r.out - ESC_STOP_US);
    if (r.exiting && r.out === ESC_STOP_US) {
      r.active = false;
      r.exiting = false;
    }
  }

  /** Demo tools: the leg resists for `ms` (extra motor current), like a spasm. */
  simulateResistance(now: number, extraA = 0.9, ms = 4000): void {
    this.tick(now);
    this.extraA = extraA;
    this.extraUntil = now + ms;
  }

  /** Simulated motor current (A): grows with speed, plus any resistance. */
  private amps(at: number): number {
    const running = this.output > EPS;
    return (running ? 0.2 + this.output * 0.9 : 0.05) + (running && at < this.extraUntil ? this.extraA : 0); // 0.5 / 0.8 / 1.1 A
  }

  private overloadStop(): void {
    this.output = 0;
    this.target = 0;
    this.fault = 'overload';
    this.rs.overSince = this.rs.limitSince = 0;
    this.rs.soft = false;
  }

  /** Same rules as the firmware's resistStep, every 100 ms. */
  private resistStep(at: number): void {
    const r = this.rs;
    if (!this.currentSensor) return;
    const a = this.amps(at);
    const driving = this.output > 0.05 && !this.calRun.active && this.fault === null;
    if (!driving) {
      r.overSince = r.limitSince = r.steadySince = 0;
      r.soft = false;
      return;
    }
    if (a > RESIST.limitA) {
      r.limitSince ||= at;
      if (at - r.limitSince >= RESIST.limitMs) {
        r.events++;
        return this.overloadStop();
      }
    } else r.limitSince = 0;
    if (!this.resistOn) return;
    const d = this.dir === 'fwd' ? 0 : 1;
    const steady = this.target > 0 && this.dir === this.targetDir && Math.abs(this.output - this.target / 3) < 0.01;
    if (steady) r.steadySince ||= at;
    else r.steadySince = 0;
    const settled = steady && at - r.steadySince >= RESIST.learnMs;
    let base = -1;
    for (let l = this.target; l <= 3; l++) {
      if (l > 0 && r.n[d][l] >= RESIST.learnN) {
        base = r.base[d][l];
        break;
      }
    }
    const learn = () => {
      const n = r.n[d][this.target];
      if (n < RESIST.learnN) {
        r.base[d][this.target] = (r.base[d][this.target] * n + a) / (n + 1);
        r.n[d][this.target] = n + 1;
      } else r.base[d][this.target] = r.base[d][this.target] * 0.98 + a * 0.02;
    };
    if (base < 0) {
      if (settled) learn();
      return;
    }
    const threshold = Math.max(base * RESIST.factor, base + RESIST.marginA);
    if (a > threshold) {
      r.overSince ||= at;
      const over = at - r.overSince;
      if (over >= RESIST.stopMs) {
        if (!r.soft) r.events++;
        this.target = 0; // ramp down
        this.fault = 'overload';
        r.overSince = 0;
        r.soft = false;
      } else if (over >= RESIST.softMs && !r.soft) {
        r.soft = true;
        r.events++;
        if (this.target > 1) this.target = (this.target - 1) as Level;
      }
    } else {
      r.overSince = 0;
      r.soft = false;
      if (settled) learn();
    }
  }

  /** Simulated crank speed for a raw pulse: nothing inside the dead zone, then roughly linear. */
  private calRpm(): number {
    const off = this.calRun.out - ESC_STOP_US;
    const dz = off >= 0 ? SIM_DEADBAND_US.fwd : SIM_DEADBAND_US.rev;
    return Math.abs(off) > dz ? (Math.abs(off) - dz) * 0.45 : 0;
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
    if (at - this.rs.lastAt >= SAMPLE_MS) {
      this.rs.lastAt = at;
      this.resistStep(at);
    }
    if (this.calRun.active) return this.calStep(dtMs, at);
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
    this.pulses += ((this.calRun.active ? this.calRpm() : this.rpm()) * dtMs) / 60000; // one mark per turn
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

  /** Calibration in use (for tests). */
  getCalibration(): Calibration {
    return this.cal;
  }

  getState(): DeviceState {
    const calMoving = this.calRun.active && this.calRun.out !== ESC_STOP_US;
    const running = this.output > EPS || calMoving;
    const rpm = this.calRun.active ? this.calRpm() : this.rpm();
    return {
      level: this.reachedLevel(),
      targetLevel: this.target,
      running,
      rpm: this.speedOn ? Math.round(rpm * 10) / 10 : null,
      current: this.currentSensor ? Math.round(this.amps(this.lastTickAt) * 100) / 100 : null,
      fault: this.fault,
      source: this.source,
      dir: this.dir,
      targetDir: this.targetDir,
      maxLevel: this.maxLevel,
      batteryV: Math.round(this.batteryV * 10) / 10,
      batteryPct: batteryPercent(this.batteryV, 3),
      batteryLow: this.batteryV < BATTERY_WARN_V_PER_CELL * 3,
      fw: LATEST_FIRMWARE,
      reversible: this.reversible,
      calActive: this.calRun.active,
      calUs: this.calRun.active ? Math.round(this.calRun.out) : null,
      calib: { ...this.cal, fwd: [...this.cal.fwd], rev: [...this.cal.rev], db: [...this.cal.db] },
      sensors: { speed: this.speedOn, current: this.currentSensor, resist: this.resistOn },
      pulses: Math.floor(this.pulses),
      resistN: this.currentSensor ? this.rs.events : null,
    };
  }
}
