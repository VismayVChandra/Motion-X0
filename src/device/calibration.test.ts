import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareVersions, LATEST_FIRMWARE } from './firmware';
import { MotorModel, SIM_DEADBAND_US } from './motorModel';
import { ESC_STOP_US, FACTORY_CALIBRATION, parseCommand, parseDeviceMessage, validCalibration } from './protocol';
import type { Command } from './types';

/** Run the model with an app heartbeat every 100 ms. */
function hold(m: MotorModel, t: { now: number }, ms: number) {
  for (let i = 0; i < ms; i += 100) {
    t.now += 100;
    m.command({ cmd: 'ping' }, t.now);
  }
}
const send = (m: MotorModel, t: { now: number }, c: Command, source: 'app' | 'ir' | 'keypad' = 'app') => m.command(c, t.now, source);

describe('calibration rules', () => {
  it('factory values are valid', () => {
    expect(validCalibration(FACTORY_CALIBRATION)).toBe(true);
  });
  it('rejects levels out of order, starts above Gentle and pulses past the hard limits', () => {
    expect(validCalibration({ fwd: [1590, 1585, 1615], rev: [1410, 1395, 1385], db: [55, 58] })).toBe(false);
    expect(validCalibration({ fwd: [1590, 1605, 1615], rev: [1410, 1395, 1385], db: [95, 58] })).toBe(false);
    expect(validCalibration({ fwd: [1590, 1605, 1700], rev: [1410, 1395, 1385], db: [55, 58] })).toBe(false);
    expect(validCalibration({ fwd: [1590, 1605, 1615], rev: [1410, 1395, 1300], db: [55, 58] })).toBe(false);
    expect(validCalibration({ fwd: [1590, 1605, 1615], rev: [1410, 1395, 1385], db: [2, 58] })).toBe(false);
    expect(validCalibration({ fwd: [1590, 1605, 1615], rev: [1410, 1395, 1385], db: [55, 58] })).toBe(true);
  });
  it('a one-way ESC only checks forward', () => {
    expect(validCalibration({ fwd: [1590, 1605, 1615], rev: [0, 0, 0], db: [55, 0] }, false)).toBe(true);
  });
});

describe('calibration commands on the wire', () => {
  it('parses the commands like the firmware', () => {
    expect(parseCommand('{"cmd":"cal_start"}')).toEqual({ cmd: 'cal_start' });
    expect(parseCommand('{"cmd":"cal_pulse","us":1580}')).toEqual({ cmd: 'cal_pulse', us: 1580 });
    expect(parseCommand('{"cmd":"cal_pulse","us":15.5}')).toBeNull();
    expect(parseCommand('{"cmd":"cal_pulse","us":5000}')).toBeNull();
    expect(parseCommand('{"cmd":"cal_save","fwd":[1,2,3],"rev":[4,5,6],"db":[7,8]}')).toEqual({ cmd: 'cal_save', fwd: [1, 2, 3], rev: [4, 5, 6], db: [7, 8] });
    expect(parseCommand('{"cmd":"cal_save","fwd":[1,2],"rev":[4,5,6],"db":[7,8]}')).toBeNull();
  });
  it('reads the calibration fields of the state, and their absence on older firmware', () => {
    const s = parseDeviceMessage(
      '{"type":"state","level":0,"running":true,"fw":"0.10.0","reversible":false,"cal_active":true,"cal_us":1580,"cal":{"fwd":[1590,1605,1615],"rev":[1410,1395,1385],"db":[55,58],"custom":true}}',
    );
    expect(s).toMatchObject({ fw: '0.10.0', reversible: false, calActive: true, calUs: 1580, calib: { fwd: [1590, 1605, 1615], db: [55, 58], custom: true } });
    const old = parseDeviceMessage('{"type":"state","level":0,"running":false}');
    expect(old).toMatchObject({ fw: null, reversible: true, calActive: false, calUs: null, calib: null });
  });
});

describe('calibration mode (simulator, same rules as the firmware)', () => {
  it('starts only from a standstill and only from the app', () => {
    const t = { now: 0 };
    const m = new MotorModel(0);
    send(m, t, { cmd: 'set_speed', level: 1 });
    hold(m, t, 1000);
    send(m, t, { cmd: 'cal_start' });
    expect(m.getState().calActive).toBe(false);
    send(m, t, { cmd: 'stop' });
    hold(m, t, 4000);
    send(m, t, { cmd: 'cal_start' }, 'keypad');
    expect(m.getState().calActive).toBe(false);
    send(m, t, { cmd: 'cal_start' });
    expect(m.getState()).toMatchObject({ calActive: true, calUs: ESC_STOP_US, running: false });
  });

  it('slews the pulse at no more than 60 µs/s, clamps it, and the motor only turns past the dead zone', () => {
    const t = { now: 0 };
    const m = new MotorModel(0);
    send(m, t, { cmd: 'cal_start' });
    send(m, t, { cmd: 'cal_pulse', us: 1580 });
    hold(m, t, 1000);
    expect(m.getState().calUs).toBe(1560);
    expect(m.getState().rpm).toBe(0); // still inside the 62 µs dead zone
    hold(m, t, 1000);
    expect(m.getState().calUs).toBe(1580);
    expect(m.getState().rpm).toBeGreaterThan(0);
    expect(1580 - ESC_STOP_US).toBeGreaterThan(SIM_DEADBAND_US.fwd);
    send(m, t, { cmd: 'cal_pulse', us: 1900 });
    hold(m, t, 3000);
    expect(m.getState().calUs).toBe(1640);
    send(m, t, { cmd: 'set_speed', level: 3 }); // speed keys do nothing while calibrating
    expect(m.getState().targetLevel).toBe(0);
  });

  it('reverses only through stop, after a 1 s pause', () => {
    const t = { now: 0 };
    const m = new MotorModel(0);
    send(m, t, { cmd: 'cal_start' });
    send(m, t, { cmd: 'cal_pulse', us: 1560 });
    hold(m, t, 1500);
    send(m, t, { cmd: 'cal_pulse', us: 1440 });
    let stopSince: number | null = null;
    let reversedAfterPause = false;
    for (let i = 0; i < 60; i++) {
      hold(m, t, 100);
      const us = m.getState().calUs!;
      if (us === ESC_STOP_US) stopSince ??= t.now;
      if (us < ESC_STOP_US) {
        reversedAfterPause = stopSince !== null && t.now - stopSince >= 1000;
        break;
      }
    }
    expect(reversedAfterPause).toBe(true);
  });

  it('a stop, an e-stop or a lost link ends calibration at once', () => {
    for (const end of ['stop', 'estop', 'link'] as const) {
      const t = { now: 0 };
      const m = new MotorModel(0);
      send(m, t, { cmd: 'cal_start' });
      send(m, t, { cmd: 'cal_pulse', us: 1600 });
      hold(m, t, 2000);
      if (end === 'link') m.tick((t.now += 2100));
      else send(m, t, { cmd: end }, end === 'stop' ? 'keypad' : 'app');
      const s = m.getState();
      expect(s.calActive).toBe(false);
      expect(s.running).toBe(false);
      if (end === 'link') expect(s.fault).toBe('heartbeat_timeout');
      if (end === 'estop') expect(s.fault).toBe('estop');
    }
  });

  it('saves valid values (then ramps back to stop and leaves), refuses invalid ones, and resets to factory', () => {
    const t = { now: 0 };
    const m = new MotorModel(0);
    send(m, t, { cmd: 'cal_start' });
    send(m, t, { cmd: 'cal_pulse', us: 1590 });
    hold(m, t, 2000);
    send(m, t, { cmd: 'cal_save', fwd: [1590, 1585, 1615], rev: [1410, 1395, 1385], db: [55, 58] });
    expect(m.getState().calib?.custom).toBe(false);
    expect(m.getState().calActive).toBe(true);
    send(m, t, { cmd: 'cal_save', fwd: [1590, 1605, 1615], rev: [1410, 1395, 1385], db: [55, 58] });
    hold(m, t, 3000);
    expect(m.getState()).toMatchObject({ calActive: false, running: false, calib: { fwd: [1590, 1605, 1615], db: [55, 58], custom: true } });
    send(m, t, { cmd: 'cal_reset' });
    expect(m.getState().calib).toEqual(FACTORY_CALIBRATION);
  });
});

describe('firmware version', () => {
  it('the app knows the firmware it ships with', () => {
    const ino = readFileSync(join(__dirname, '../../firmware/motionx/motionx.ino'), 'utf8');
    expect(ino).toContain(`static const char *FW_VERSION = "${LATEST_FIRMWARE}";`);
  });
  it('compares versions numerically', () => {
    expect(compareVersions('0.9.1', '0.10.0')).toBe(-1);
    expect(compareVersions('0.10.0', '0.10.0')).toBe(0);
    expect(compareVersions('1.0', '0.10.3')).toBe(1);
    expect(compareVersions(null, '0.10.0')).toBe(-1);
  });
});
