import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionRunner, RESIST_HOLD_MS, type SessionResult } from '../session/runner';
import { sanitizeRecord } from '../store/sessions';
import { DeviceController } from './controller';
import { MotorModel, RESIST } from './motorModel';
import { parseCommand } from './protocol';
import { SimDevice } from './sim';

/** Run the model with an app heartbeat every 100 ms. */
function hold(m: MotorModel, t: { now: number }, ms: number) {
  for (let i = 0; i < ms; i += 100) {
    t.now += 100;
    m.command({ cmd: 'ping' }, t.now);
  }
}

describe('sensors (simulator, same rules as firmware 0.12)', () => {
  it('parses set_sensors like the firmware', () => {
    expect(parseCommand('{"cmd":"set_sensors","speed":true}')).toEqual({ cmd: 'set_sensors', speed: true });
    expect(parseCommand('{"cmd":"set_sensors","resist":false,"speed":"yes"}')).toEqual({ cmd: 'set_sensors', resist: false });
  });

  it('the speed sensor switch controls rpm; pulses count turns', () => {
    const t = { now: 0 };
    const m = new MotorModel(0);
    m.command({ cmd: 'set_sensors', speed: false }, t.now);
    m.command({ cmd: 'set_speed', level: 2 }, t.now);
    hold(m, t, 4000);
    expect(m.getState().rpm).toBeNull();
    m.command({ cmd: 'set_sensors', speed: true }, t.now);
    const before = m.getState().pulses!;
    hold(m, t, 60_000); // a minute at 25 rpm
    expect(m.getState().rpm).toBe(25);
    expect(m.getState().pulses! - before).toBe(25);
    expect(m.getState().sensors).toEqual({ speed: true, current: true, resist: true });
  });

  it('learns the normal current, ignores a short bump, slows down on resistance, then stops', () => {
    const t = { now: 0 };
    const m = new MotorModel(0);
    m.command({ cmd: 'set_speed', level: 2 }, t.now);
    hold(m, t, 6000); // ramp up + learn
    expect(m.getState()).toMatchObject({ targetLevel: 2, fault: null, resistN: 0 });
    m.simulateResistance(t.now, 1.4, 300); // brief bump
    hold(m, t, 1000);
    expect(m.getState()).toMatchObject({ targetLevel: 2, resistN: 0 });
    m.simulateResistance(t.now, 1.4, 900); // resists ~1 s: one level slower, no stop
    hold(m, t, 600);
    expect(m.getState()).toMatchObject({ targetLevel: 1, fault: null, resistN: 1 });
    hold(m, t, 3000);
    expect(m.getState().fault).toBeNull();
    // keeps resisting: stop
    m.command({ cmd: 'set_speed', level: 2 }, t.now);
    hold(m, t, 6000);
    m.simulateResistance(t.now, 1.4, 4000);
    hold(m, t, RESIST.stopMs + 400);
    expect(m.getState()).toMatchObject({ targetLevel: 0, fault: 'overload', resistN: 2 });
    hold(m, t, 4000);
    m.command({ cmd: 'set_speed', level: 1 }, t.now); // someone checked: a deliberate start clears it
    expect(m.getState().fault).toBeNull();
  });

  it('switched off: no slowing, but the hard current limit still cuts the motor', () => {
    const t = { now: 0 };
    const m = new MotorModel(0);
    m.command({ cmd: 'set_sensors', resist: false }, t.now);
    m.command({ cmd: 'set_speed', level: 2 }, t.now);
    hold(m, t, 6000);
    m.simulateResistance(t.now, 1.2, 3000); // 2.0 A: under the limit
    hold(m, t, 3000);
    expect(m.getState()).toMatchObject({ targetLevel: 2, fault: null });
    m.simulateResistance(t.now, 2.5, 3000); // 3.3 A: over the 3 A limit
    hold(m, t, 500);
    expect(m.getState()).toMatchObject({ running: false, fault: 'overload' });
  });
});

describe('session with resistance', () => {
  let ctrl: DeviceController;
  let results: SessionResult[];
  let runner: SessionRunner;
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T09:00:00Z'));
    ctrl = new DeviceController(() => new SimDevice({ jitter: false }));
    const p = ctrl.connect();
    await vi.advanceTimersByTimeAsync(300);
    await p;
    results = [];
    runner = new SessionRunner(ctrl, (r) => results.push(r));
  });
  afterEach(() => {
    runner.dispose();
    ctrl.dispose();
    vi.useRealTimers();
  });

  it('keeps the machine’s slow-down for a minute, then returns to the plan; records events and current', async () => {
    runner.start({ durationSec: 180, level: 3, pattern: 'constant' });
    await vi.advanceTimersByTimeAsync(8000);
    expect(ctrl.state.value?.targetLevel).toBe(3);
    (ctrl.sim() as SimDevice).simulateResistance();
    await vi.advanceTimersByTimeAsync(1000);
    expect(runner.resistEvents.value).toBe(1);
    expect(ctrl.state.value?.targetLevel).toBe(2);
    // not undone by the runner, even after the resistance is over
    await vi.advanceTimersByTimeAsync(10_000);
    expect(runner.status.value).toBe('running');
    expect(ctrl.state.value?.targetLevel).toBe(2);
    expect(runner.easedUntil.value).toBeGreaterThan(Date.now());
    await vi.advanceTimersByTimeAsync(RESIST_HOLD_MS);
    expect(ctrl.state.value?.targetLevel).toBe(3); // back to the plan
    await vi.advanceTimersByTimeAsync(180_000);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ resistEvents: 1, measured: true });
    expect(results[0].avgCurrent).toBeGreaterThan(1);
    // stored and restored with the record
    const rec = sanitizeRecord({ ...results[0], id: 'x', comfort: 8, note: '' })!;
    expect(rec).toMatchObject({ resistEvents: 1, measured: true, avgCurrent: results[0].avgCurrent });
  });

  it('a resistance stop pauses the session with the reason', async () => {
    runner.start({ durationSec: 180, level: 1, pattern: 'constant' });
    await vi.advanceTimersByTimeAsync(8000);
    (ctrl.sim() as SimDevice).simulateResistance();
    await vi.advanceTimersByTimeAsync(4000);
    expect(ctrl.state.value?.fault).toBe('overload');
    expect(runner.status.value).toBe('paused');
    expect(runner.pauseReason.value).toBe('device_stopped');
  });
});

describe('older records', () => {
  it('load with no resistance data and estimated cycles', () => {
    const rec = sanitizeRecord({ id: 'a', startedAt: 1, endedAt: 2, plannedSec: 60, activeSec: 60, level: 1, cycles: 3, comfort: 7 });
    expect(rec).toMatchObject({ resistEvents: 0, avgCurrent: null, measured: false });
  });
});
