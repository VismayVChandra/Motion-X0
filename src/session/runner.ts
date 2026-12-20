import { computed, signal, type ReadonlySignal } from '@preact/signals';
import type { LinkState } from '../device/controller';
import type { DeviceState, Direction, Level } from '../device/types';
import { buildSchedule, cyclesFor, phaseAt, type PatternId, type Phase, type SetsConfig, type SpeedLevel } from './patterns';

export type RunStatus = 'idle' | 'running' | 'paused' | 'finished';
/** user: Pause button · connection: link lost · device_stopped: IR remote or device safety stop */
export type PauseReason = 'user' | 'connection' | 'device_stopped';
export type EndReason = 'completed' | 'ended_early' | 'estop';

export interface SessionConfig {
  durationSec: number;
  level: SpeedLevel;
  pattern: PatternId;
  /** Only for the 'sets' pattern. */
  sets?: SetsConfig;
  /** Pain score 0-10 asked before the session (when the plan asks for it). */
  prePain?: number | null;
  /** Prescribed direction; default forward. */
  direction?: DirectionMode;
  /** For 'alternate': switch direction every this many seconds. */
  alternateSec?: number;
}

export type DirectionMode = 'forward' | 'backward' | 'alternate';

/** Direction at `activeMs` into the session. */
export function directionAt(mode: DirectionMode | undefined, alternateSec: number | undefined, activeMs: number): Direction {
  if (mode === 'backward') return 'rev';
  if (mode === 'alternate' && alternateSec && alternateSec > 0) {
    return Math.floor(activeMs / 1000 / alternateSec) % 2 === 1 ? 'rev' : 'fwd';
  }
  return 'fwd';
}

export interface SessionResult {
  startedAt: number;
  endedAt: number;
  plannedSec: number;
  activeSec: number;
  level: SpeedLevel;
  pattern: PatternId;
  cycles: number;
  endReason: EndReason;
  mode: 'demo' | 'device';
  /** Pain score 0-10 before the session, or null if not asked. */
  prePain: number | null;
  /** Times the machine felt the leg resist and slowed down or stopped (needs the current sensor). */
  resistEvents?: number;
  /** Average motor current while moving, in amps; null without a current sensor. */
  avgCurrent?: number | null;
  /** Cycles counted by the speed sensor (true) or estimated from the speed level (false). */
  measured?: boolean;
}

/** What the runner needs from the device controller (lets tests pass a fake). */
export interface SessionDevice {
  readonly state: ReadonlySignal<DeviceState | null>;
  readonly link: ReadonlySignal<LinkState>;
  readonly kind: ReadonlySignal<'real' | 'sim' | null>;
  setLevel(level: Level, dir?: Direction): boolean;
  stop(): boolean;
}

export const TICK_MS = 250;
/** After the machine slowed down because the leg resisted, stay at that speed this long. */
export const RESIST_HOLD_MS = 60_000;
/** After commanding a level, wait this long before trusting the device's reported target. */
export const COMMAND_GRACE_MS = 1500;
/** Longest gap counted as exercise time (e.g. after the browser throttled timers). */
const MAX_TICK_GAP_MS = 1000;

export type StartBlock = 'not_connected' | 'estop' | 'not_ready' | 'already_running';

/** A device fault that blocks speed commands but is not the e-stop or a heartbeat timeout (e.g. ESC arming). */
export const isNotReadyFault = (fault: string | null | undefined) =>
  !!fault && fault !== 'estop' && fault !== 'heartbeat_timeout';

/**
 * Runs one exercise session: timer, pattern phases → device levels, cycle count,
 * automatic pause when the link drops or the device stops, and the final result.
 */
export class SessionRunner {
  readonly status = signal<RunStatus>('idle');
  readonly pauseReason = signal<PauseReason | null>(null);
  readonly config = signal<SessionConfig | null>(null);
  readonly schedule = signal<Phase[]>([]);
  readonly activeMs = signal(0);
  readonly cycles = signal(0);
  readonly result = signal<SessionResult | null>(null);
  /** Direction the session is asking for right now. */
  readonly direction = signal<Direction>('fwd');
  /** Resistance episodes in this session (counted by the machine). */
  readonly resistEvents = signal(0);
  /** Until when the session stays at a lower speed after resistance (ms timestamp), else 0. */
  readonly easedUntil = signal(0);

  readonly plannedMs = computed(() => (this.config.value?.durationSec ?? 0) * 1000);
  readonly remainingMs = computed(() => Math.max(0, this.plannedMs.value - this.activeMs.value));
  readonly progress = computed(() => (this.plannedMs.value ? Math.min(1, this.activeMs.value / this.plannedMs.value) : 0));
  readonly phase = computed(() =>
    this.schedule.value.length ? phaseAt(this.schedule.value, this.activeMs.value / 1000) : null,
  );
  /** A session is underway (running or paused). */
  readonly inProgress = computed(() => this.status.value === 'running' || this.status.value === 'paused');

  private timer: ReturnType<typeof setInterval> | null = null;
  private lastTick = 0;
  private startedAt = 0;
  private lastCommanded: Level | null = null;
  private lastDir: Direction = 'fwd';
  private commandedAt = 0;
  private resistBase: number | null = null;
  private easedLevel: Level = 0;
  private currentSum = 0;
  private currentMs = 0;
  private measured = false;

  constructor(
    private readonly device: SessionDevice,
    private readonly onFinish: (result: SessionResult) => void = () => {},
  ) {}

  /** Why a session cannot start right now, or null if it can. */
  canStart(): StartBlock | null {
    if (this.inProgress.peek()) return 'already_running';
    if (this.device.link.peek() !== 'connected' || !this.device.state.peek()) return 'not_connected';
    const fault = this.device.state.peek()?.fault;
    if (fault === 'estop') return 'estop';
    if (isNotReadyFault(fault)) return 'not_ready';
    return null;
  }

  start(config: SessionConfig): boolean {
    if (this.canStart()) return false;
    this.config.value = config;
    this.schedule.value = buildSchedule(config.pattern, config.durationSec, config.level, config.sets);
    this.activeMs.value = 0;
    this.cycles.value = 0;
    this.resistEvents.value = 0;
    this.easedUntil.value = 0;
    this.resistBase = null;
    this.currentSum = this.currentMs = 0;
    this.measured = false;
    this.result.value = null;
    this.pauseReason.value = null;
    this.startedAt = Date.now();
    this.lastCommanded = null;
    this.lastDir = 'fwd';
    this.direction.value = directionAt(config.direction, config.alternateSec, 0);
    this.status.value = 'running';
    this.lastTick = Date.now();
    this.tick(); // command the first level right away
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => this.tick(), TICK_MS);
    return true;
  }

  /** User pause: stops the motor and freezes the timer. */
  pause(): void {
    this.pauseFor('user');
  }

  /** Resume after any pause. Returns false if the device is not ready. */
  resume(): boolean {
    if (this.status.peek() !== 'paused') return false;
    if (this.device.link.peek() !== 'connected' || this.device.state.peek()?.fault === 'estop') return false;
    this.pauseReason.value = null;
    this.lastCommanded = null;
    this.lastTick = Date.now();
    this.status.value = 'running';
    this.tick();
    return true;
  }

  /** End now (saved as completed if the time is up, otherwise "ended early"). */
  end(): void {
    if (!this.inProgress.peek()) return;
    this.finish(this.activeMs.peek() >= this.plannedMs.peek() ? 'completed' : 'ended_early');
  }

  /** Forget a finished session (back to idle). */
  clear(): void {
    if (this.inProgress.peek()) return;
    this.status.value = 'idle';
    this.config.value = null;
    this.schedule.value = [];
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  // ---------- internals ----------

  private tick(): void {
    const status = this.status.peek();
    if (status !== 'running' && status !== 'paused') return;
    const st = this.device.state.peek();

    if (st?.fault === 'estop') {
      this.finish('estop');
      return;
    }
    const now = Date.now();
    const dt = Math.min(MAX_TICK_GAP_MS, Math.max(0, now - this.lastTick));
    this.lastTick = now;
    if (status === 'paused') {
      // Stopped at the machine, then started again at the machine (IR remote or keypad):
      // carry on with the session. The app then sets the speed its plan asks for.
      if (
        this.pauseReason.peek() === 'device_stopped' &&
        st &&
        st.targetLevel > 0 &&
        (st.source === 'ir' || st.source === 'keypad') &&
        this.device.link.peek() === 'connected'
      ) {
        this.resume();
      }
      return;
    }

    if (this.device.link.peek() !== 'connected') {
      this.pauseFor('connection');
      return;
    }

    if (st?.running) {
      this.cycles.value = this.cycles.peek() + cyclesFor(st.rpm, st.level, dt);
      if (st.rpm !== null) this.measured = true;
      if (st.current !== null) {
        this.currentSum += st.current * dt;
        this.currentMs += dt;
      }
    }
    // The machine counts resistance episodes; a new one means it slowed down (or stopped).
    if (st?.resistN != null) {
      this.resistBase ??= st.resistN;
      const n = st.resistN - this.resistBase;
      if (n > this.resistEvents.peek()) {
        this.resistEvents.value = n;
        if (st.targetLevel > 0) {
          this.easedLevel = st.targetLevel;
          this.easedUntil.value = now + RESIST_HOLD_MS;
          this.lastCommanded = st.targetLevel; // do not undo the machine's slow-down
          this.commandedAt = now;
        }
      }
    }
    const active = this.activeMs.peek() + dt;
    this.activeMs.value = Math.min(active, this.plannedMs.peek());
    if (active >= this.plannedMs.peek()) {
      this.finish('completed');
      return;
    }

    const planned = phaseAt(this.schedule.peek(), active / 1000).phase.level;
    const eased = now < this.easedUntil.peek() && planned > 0;
    if (!eased && this.easedUntil.peek()) this.easedUntil.value = 0;
    const desired = (eased ? Math.min(planned, this.easedLevel) : planned) as Level;
    const cfg = this.config.peek();
    const dir = directionAt(cfg?.direction, cfg?.alternateSec, active);
    this.direction.value = dir;
    if (desired !== this.lastCommanded || dir !== this.lastDir) {
      // The machine stops and pauses before turning the other way; the timer keeps running.
      this.device.setLevel(desired, dir);
      this.lastCommanded = desired;
      this.lastDir = dir;
      this.commandedAt = now;
    } else if (st && now - this.commandedAt > COMMAND_GRACE_MS) {
      if (st.targetLevel === 0 && desired > 0) {
        this.pauseFor('device_stopped'); // IR remote stop or a device-side safety stop
      } else if (st.targetLevel !== desired || (desired > 0 && st.targetDir !== dir)) {
        this.device.setLevel(desired, dir); // command was lost or overridden: ask again
        this.commandedAt = now;
      }
    }
  }

  private pauseFor(reason: PauseReason): void {
    if (this.status.peek() !== 'running') return;
    this.status.value = 'paused';
    this.pauseReason.value = reason;
    this.lastCommanded = null;
    this.device.stop();
  }

  private finish(reason: EndReason): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (reason !== 'estop') this.device.stop();
    const cfg = this.config.peek()!;
    const result: SessionResult = {
      startedAt: this.startedAt,
      endedAt: Date.now(),
      plannedSec: cfg.durationSec,
      activeSec: Math.round(this.activeMs.peek() / 1000),
      level: cfg.level,
      pattern: cfg.pattern,
      cycles: Math.round(this.cycles.peek()),
      endReason: reason,
      mode: this.device.kind.peek() === 'real' ? 'device' : 'demo',
      prePain: typeof cfg.prePain === 'number' ? cfg.prePain : null,
      resistEvents: this.resistEvents.peek(),
      avgCurrent: this.currentMs > 0 ? Math.round((this.currentSum / this.currentMs) * 100) / 100 : null,
      measured: this.measured,
    };
    this.result.value = result;
    this.pauseReason.value = null;
    this.status.value = 'finished';
    this.onFinish(result);
  }
}
