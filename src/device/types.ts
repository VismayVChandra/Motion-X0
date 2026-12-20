/** Speed level. 0 = stop, 1..3 = speed levels (matches the IR remote mapping). */
export type Level = 0 | 1 | 2 | 3;

export type FaultCode = 'estop' | 'heartbeat_timeout' | 'esc_not_armed' | 'battery_low' | 'stalled' | 'overload' | (string & {});

export type ControlSource = 'app' | 'ir' | 'keypad' | 'none';

/** Direction of motion: forward or backward (bidirectional ESC). */
export type Direction = 'fwd' | 'rev';

/** Limits stored on the machine; they apply to the app, the IR remote and the keypad. */
export interface DeviceLimits {
  /** Highest speed level any control may use (1-3). */
  maxLevel: 1 | 2 | 3;
  /** Longest keypad timer in minutes (1-60). */
  maxMin: number;
}

/**
 * Speed calibration stored on the machine: the ESC pulse (µs) for levels 1-3 in each direction,
 * and the dead-zone edge (µs from stop) where the motor just starts turning.
 */
export interface Calibration {
  fwd: [number, number, number];
  rev: [number, number, number];
  /** Start offset forward, backward. */
  db: [number, number];
  /** false: the factory values from config.h. */
  custom: boolean;
}

/** Sensors in use (firmware 0.12). */
export interface SensorState {
  /** Speed sensor on the crank, switched on in the app. */
  speed: boolean;
  /** INA219 current sensor found. */
  current: boolean;
  /** Resistance detection on (needs the current sensor). */
  resist: boolean;
}

/** App → device commands (see docs/protocol.md). */
export type Command =
  | { cmd: 'set_speed'; level: Level; dir?: Direction }
  | { cmd: 'set_limits'; max_level: 1 | 2 | 3; max_min: number }
  | { cmd: 'stop' }
  | { cmd: 'estop' }
  | { cmd: 'reset' }
  | { cmd: 'ping' }
  // Calibration mode (docs/protocol.md, "Calibration")
  | { cmd: 'cal_start' }
  | { cmd: 'cal_pulse'; us: number }
  | { cmd: 'cal_save'; fwd: [number, number, number]; rev: [number, number, number]; db: [number, number] }
  | { cmd: 'cal_end' }
  | { cmd: 'cal_reset' }
  | { cmd: 'set_sensors'; speed?: boolean; resist?: boolean };

/** Device state as used inside the app (camelCase; the wire format is snake_case). */
export interface DeviceState {
  /** Level the output has actually reached. */
  level: Level;
  /** Level requested; differs from `level` while ramping. */
  targetLevel: Level;
  running: boolean;
  rpm: number | null;
  current: number | null;
  fault: FaultCode | null;
  source: ControlSource;
  /** Direction the motor is turning (or last turned). */
  dir: Direction;
  /** Direction requested; differs from `dir` while it stops and pauses before reversing. */
  targetDir: Direction;
  /** Speed limit stored on the machine (3 = no limit). */
  maxLevel: 1 | 2 | 3;
  /** Battery pack voltage and charge estimate; null when no battery monitor is fitted. */
  batteryV: number | null;
  batteryPct: number | null;
  /** Below the warning level: charge soon. (Below the cut-off the fault is "battery_low".) */
  batteryLow: boolean;
  /** Firmware version; null for firmware before 0.10. */
  fw: string | null;
  /** The ESC can turn backward. */
  reversible: boolean;
  /** Calibration mode: the app drives the pulse directly. */
  calActive: boolean;
  /** Pulse output in calibration mode (µs), else null. */
  calUs: number | null;
  /** Calibration in use; null for firmware before 0.10. */
  calib: Calibration | null;
  /** Sensors in use; null for firmware before 0.12. */
  sensors: SensorState | null;
  /** Speed-sensor pulses since the machine started (to test the sensor); null before 0.12. */
  pulses: number | null;
  /** Resistance episodes since the machine started (the app counts them per session); null before 0.12. */
  resistN: number | null;
}

/** Transport status, separate from what the device reports. */
export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected';

export type Unsubscribe = () => void;

/**
 * The only way the app talks to a device. `RealDevice` (WebSocket) and
 * `SimDevice` (Demo mode) both implement it, so screens never know which one is active.
 */
export interface DeviceClient {
  readonly kind: 'real' | 'sim';
  connect(): Promise<void>;
  disconnect(): void;
  /** Fire-and-forget. Returns false if the command could not be handed to the transport. */
  send(command: Command): boolean;
  getStatus(): ConnectionStatus;
  /** Last state received from the device, or null before the first one. */
  getState(): DeviceState | null;
  /** Timestamp (ms, Date.now) of the last state message received, or null. */
  getLastStateAt(): number | null;
  onState(listener: (state: DeviceState) => void): Unsubscribe;
  onStatus(listener: (status: ConnectionStatus) => void): Unsubscribe;
}
