// =====================================================================================
//  MOTION-X firmware (ESP32)
//
//  - Wi-Fi access point "MOTION-X", serves the web app from LittleFS (gzip) at 192.168.4.1
//  - WebSocket /ws speaking docs/protocol.md (JSON)
//  - ESC output with arming sequence, ramp limiting and a hard pulse ceiling
//  - 2 s heartbeat timeout while the app controls the motor
//  - IR remote still works: 0 = stop, 1/2/3 = speed levels
//  - Optional on-machine panel: 16x2 I2C LCD + 4x4 keypad with a session timer (panel.h)
//  - Sensors (0.12): speed sensor on the crank (switched on in the app), INA219 current + battery
//    (found automatically); jam stop, current limit and resistance detection
//  - Speed calibration from the app (stored on the machine) and updates over Wi-Fi (/update)
//
//  Safety authority lives HERE, not in the app: boot stopped, ramp, timeout, e-stop latch.
//  Not a medical device. Prototype. Use under supervision.
//
//  Libraries: ESP Async WebServer + Async TCP (ESP32Async), ArduinoJson 7, IRremote 4.
//  Calibration constants: config.h
// =====================================================================================
#include <Arduino.h>
#include <WiFi.h>
#include <DNSServer.h>
#include <ESPmDNS.h>          // "motionx.local" on networks that support it
#include <LittleFS.h>
#include <AsyncTCP.h>
#include <ESPAsyncWebServer.h>
#include <ArduinoJson.h>
#include <Preferences.h>      // limits and calibration survive power-off (ESP32 NVS)
#include <Update.h>           // firmware and app updates over Wi-Fi
#define NO_LED_FEEDBACK_CODE   // no status LED on this board; also silences an IRremote notice
#include <IRremote.hpp>
#include "config.h"

#include <Wire.h>
#if USE_LCD
#include "lcd_i2c.h"
#endif
#include "ina219.h"

static const char *FW_VERSION = "0.12.0";

// ---------------------------------------------------------------- Motor state (loop task only)
enum Source : uint8_t { SRC_NONE, SRC_APP, SRC_IR, SRC_KEYPAD };
enum Fault : uint8_t { FAULT_NONE, FAULT_ESTOP, FAULT_HEARTBEAT, FAULT_NOT_ARMED, FAULT_BATTERY, FAULT_STALL, FAULT_OVERLOAD };

struct Motor {
  float output = 0.0f;          // 0..1 (0 = ESC_STOP_US), in the current direction
  uint8_t target = 0;           // requested level 0..3
  Fault fault = FAULT_NOT_ARMED;
  Source source = SRC_NONE;
  uint32_t lastAppMsgMs = 0;
  uint32_t armedAtMs = 0;
  int8_t dir = 1;               // +1 forward, -1 backward: the way the motor turns (or last turned)
  int8_t targetDir = 1;         // requested direction; reversing goes through a full stop + pause
  uint32_t stoppedSinceMs = 0;  // when the output last reached zero
  uint8_t maxLevel = 3;         // limit stored on the machine (therapist's plan); applies to every control
  uint8_t maxMin = TIMER_MAX_MIN;
} motor;

static Preferences prefs;

// ---------------------------------------------------------------- Commands from the WebSocket task
// AsyncWebServer callbacks run in the async_tcp task, so they only enqueue; loop() applies.
enum CmdType : uint8_t {
  CMD_SET_SPEED, CMD_STOP, CMD_ESTOP, CMD_RESET, CMD_PING, CMD_SET_LIMITS,
  CMD_CAL_START, CMD_CAL_PULSE, CMD_CAL_SAVE, CMD_CAL_END, CMD_CAL_RESET, CMD_SET_SENSORS
};
struct Cmd {
  CmdType type;
  uint8_t level;      // SET_SPEED: level · SET_LIMITS: max level
  uint32_t clientId;
  int8_t dir;         // SET_SPEED: +1 forward, -1 backward, 0 = keep the current direction
  uint8_t maxMin;     // SET_LIMITS: longest keypad timer
  uint16_t us = 0;    // CAL_PULSE: pulse to drive
  uint16_t pulses[6] = {};  // CAL_SAVE: forward levels 1-3, backward levels 1-3
  uint16_t deadband[2] = {};  // CAL_SAVE: start offset forward, backward
  int8_t speedSensor = -1;    // SET_SENSORS: 1 on, 0 off, -1 unchanged
  int8_t resist = -1;
};
static QueueHandle_t cmdQueue;

// ---------------------------------------------------------------- Telemetry
/** Which sensors are in use. The speed sensor and resistance detection are settings (NVS); the
 *  INA219 is found on the I2C bus at boot. */
struct Sensors {
  bool speed = false;     // speed sensor fitted and switched on in the app
  bool resist = true;     // resistance detection (needs the INA219)
  bool current = false;   // INA219 found
} sens;
static volatile uint32_t hallPulses = 0;       // since the last rpm update
static volatile uint32_t hallTotal = 0;        // since boot (shown live in the app to test the sensor)
static volatile uint32_t hallLastUs = 0;
static volatile uint32_t hallLastPulseMs = 0;  // for the jam stop
static float batteryV = 0;            // filtered pack voltage
static bool batteryAvailable = false;
static bool batteryLow = false;       // below the warning level ("Battery low")
static uint32_t batteryBelowSinceMs = 0;
static uint32_t batteryOkSinceMs = 0;
static float rpmValue = 0;
static bool rpmAvailable = false;
static float currentValue = 0;
static bool currentAvailable = false;

// ---------------------------------------------------------------- Network
static DNSServer dns;
static AsyncWebServer server(80);
static AsyncWebSocket ws("/ws");

// ---------------------------------------------------------------- Speed calibration (stored on the machine)
// The pulse for each level and the dead-zone edge. config.h holds the factory values; the app's
// calibration wizard (docs/protocol.md, "Calibration") stores measured ones in NVS.
struct Calibration {
  uint16_t fwd[4];
  uint16_t rev[4];
  uint16_t deadbandFwd;
  uint16_t deadbandRev;
  bool custom;
  float refV;  // battery voltage when calibrated: speed compensation keeps these speeds at any charge
};
static Calibration cal;

/** Calibration mode: the app drives the ESC pulse directly (slewed, with all the stop rules). */
struct CalRun {
  bool active = false;
  bool exiting = false;          // ramping back to stop before leaving calibration
  uint16_t target = ESC_STOP_US;
  float out = ESC_STOP_US;
  int8_t side = 0;               // +1 / -1: the side of stop last driven (reversing needs a pause)
  uint32_t stoppedSinceMs = 0;
} calRun;

#define CAL_SLEW_US_PER_S 60.0f   // how fast the calibration pulse may change
#define CAL_BLOB_VERSION 2   // 2: + battery voltage at calibration (version 1 still loads)

// ---------------------------------------------------------------- ESC output (works on ESP32 core 2.x and 3.x)
static const uint8_t ESC_RES_BITS = 16;
#if ESP_ARDUINO_VERSION_MAJOR < 3
static const uint8_t ESC_CHANNEL = 0;
#endif

static void escWriteUs(uint32_t us) {
  if (us > ESC_MAX_US_LIMIT) us = ESC_MAX_US_LIMIT;   // hard ceiling, whatever the maths says
#if ESC_REVERSIBLE
  if (us < ESC_MIN_US_LIMIT) us = ESC_MIN_US_LIMIT;   // hard floor for backward
#else
  if (us < ESC_STOP_US) us = ESC_STOP_US;              // one-way ESC: never below stop
#endif
  const uint32_t periodUs = 1000000UL / ESC_FREQ_HZ;
  const uint32_t duty = (uint32_t)(((uint64_t)us * ((1UL << ESC_RES_BITS) - 1)) / periodUs);
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcWrite(PIN_ESC, duty);
#else
  ledcWrite(ESC_CHANNEL, duty);
#endif
}

static void escBegin() {
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcAttach(PIN_ESC, ESC_FREQ_HZ, ESC_RES_BITS);
#else
  ledcSetup(ESC_CHANNEL, ESC_FREQ_HZ, ESC_RES_BITS);
  ledcAttachPin(PIN_ESC, ESC_CHANNEL);
#endif
  escWriteUs(ESC_STOP_US);   // boot stopped
}

/** Output 0..1 in direction `dir` → pulse, interpolated between the calibrated per-level pulses. */
static uint32_t outputToUs(float output, int8_t dir) {
  if (output <= 0.0005f) return ESC_STOP_US;
  const uint16_t *table = cal.fwd;
  uint16_t deadband = cal.deadbandFwd;
#if ESC_REVERSIBLE
  if (dir < 0) {
    table = cal.rev;
    deadband = cal.deadbandRev;
  }
#endif
  float scaled = output * 3.0f;
  int lo = (int)scaled;
  if (lo >= 3) return table[3];
  float frac = scaled - lo;
  // Between stop and level 1, ramp from the edge of the ESC's dead zone, not from the stop
  // pulse: the motor does not turn inside the dead zone, so ramping through it would leave the
  // whole visible speed-up (and slow-down) squeezed into a fraction of a second.
  float from = (float)table[lo];
  if (lo == 0) from = (float)ESC_STOP_US + (table[1] >= ESC_STOP_US ? (float)deadband : -(float)deadband);
  float us = from + ((float)table[lo + 1] - from) * frac;
#if BATTERY_COMPENSATE
  // Same speed at any charge: scale the part of the pulse above the ESC's dead zone by
  // reference / actual voltage (a full pack gets a smaller pulse, a low one a larger pulse).
  // The reference is the voltage the speeds were calibrated at. Needs a battery reading
  // (INA219 or the divider); without one nothing changes.
  if (batteryAvailable && batteryV > 5.0f) {
    float k = cal.refV / batteryV;
    if (k < 0.6f) k = 0.6f;
    if (k > 1.6f) k = 1.6f;
    const float off = us - (float)ESC_STOP_US;
    const float mag = fabsf(off);
    if (mag > deadband) {
      const float scaledMag = deadband + (mag - deadband) * k;
      us = (float)ESC_STOP_US + (off > 0 ? scaledMag : -scaledMag);
    }
  }
#endif
  return (uint32_t)(us + 0.5f);  // escWriteUs still applies the hard floor and ceiling
}

/** LiPo charge estimate (resting voltage per cell -> %). */
static uint8_t batteryPercent(float v) {
  static const float V[] = {3.30f, 3.60f, 3.70f, 3.75f, 3.80f, 3.85f, 3.95f, 4.10f, 4.20f};
  static const uint8_t P[] = {0, 10, 25, 40, 55, 65, 80, 95, 100};
  const float c = v / BATTERY_CELLS;
  if (c <= V[0]) return 0;
  for (int i = 1; i < 9; i++) {
    if (c <= V[i]) return (uint8_t)(P[i - 1] + (P[i] - P[i - 1]) * (c - V[i - 1]) / (V[i] - V[i - 1]) + 0.5f);
  }
  return 100;
}

/**
 * Battery rules, called with each new (filtered) reading. Below the warning level: "Battery low".
 * Below the cut-off for BATTERY_CUTOFF_MS: the motor stops (fault "battery_low", speed commands
 * refused). Clears once the pack is back above the warning level for 5 s with the motor stopped.
 */
static void batteryStep(float v, uint32_t now) {
  batteryV = v;
  batteryAvailable = true;
  batteryLow = v < BATTERY_WARN_V_PER_CELL * BATTERY_CELLS;
  if (v < BATTERY_CUTOFF_V_PER_CELL * BATTERY_CELLS) {
    if (!batteryBelowSinceMs) batteryBelowSinceMs = now ? now : 1;
    if (now - batteryBelowSinceMs >= BATTERY_CUTOFF_MS && motor.fault != FAULT_BATTERY &&
        motor.fault != FAULT_ESTOP) {
      motor.target = 0;
      motor.fault = FAULT_BATTERY;
      Serial.printf("[battery] %.1f V: below cut-off, stopping to protect the battery\n", v);
    }
  } else {
    batteryBelowSinceMs = 0;
  }
  if (motor.fault == FAULT_BATTERY) {
    if (!batteryLow && motor.output <= 0.0005f) {
      if (!batteryOkSinceMs) batteryOkSinceMs = now ? now : 1;
      if (now - batteryOkSinceMs >= 5000) {
        motor.fault = FAULT_NONE;
        Serial.println(F("[battery] recovered"));
      }
    } else {
      batteryOkSinceMs = 0;
    }
  }
}

/** Store the limits so they apply after a power cycle too (only written when they change). */
static void saveLimits() {
  prefs.putUChar("max_level", motor.maxLevel);
  prefs.putUChar("max_min", motor.maxMin);
}

static void calDefaults() {
  for (int i = 0; i < 4; i++) {
    cal.fwd[i] = LEVEL_PULSE_US[i];
#if ESC_REVERSIBLE
    cal.rev[i] = LEVEL_PULSE_REV_US[i];
#else
    cal.rev[i] = ESC_STOP_US;
#endif
  }
  cal.deadbandFwd = ESC_DEADBAND_US;
  cal.deadbandRev = ESC_DEADBAND_US;
  cal.custom = false;
  cal.refV = BATTERY_REF_V;
}

/**
 * The rules a calibration must meet (same as validCalibration in src/device/protocol.ts):
 * forward stop < start < Gentle < Steady < Brisk <= ceiling; backward the mirror image down to the
 * floor. The start (dead-zone edge) is 5..150 us from stop and below Gentle.
 */
static bool calibrationValid(const uint16_t p[6], const uint16_t db[2]) {
  if (db[0] < 5 || db[0] > 150 || p[0] <= ESC_STOP_US + db[0] - 1) return false;
  if (!(p[0] < p[1] && p[1] < p[2] && p[2] <= ESC_MAX_US_LIMIT)) return false;
#if ESC_REVERSIBLE
  if (db[1] < 5 || db[1] > 150 || p[3] + db[1] - 1 >= ESC_STOP_US) return false;
  if (!(p[3] > p[4] && p[4] > p[5] && p[5] >= ESC_MIN_US_LIMIT)) return false;
#endif
  return true;
}

static void calibrationApply(const uint16_t p[6], const uint16_t db[2], bool custom) {
  cal.fwd[0] = ESC_STOP_US;
  cal.rev[0] = ESC_STOP_US;
  for (int i = 0; i < 3; i++) {
    cal.fwd[i + 1] = p[i];
#if ESC_REVERSIBLE
    cal.rev[i + 1] = p[i + 3];
#endif
  }
  cal.deadbandFwd = db[0];
#if ESC_REVERSIBLE
  cal.deadbandRev = db[1];
#endif
  cal.custom = custom;
}

/** Stored layout: version, 6 pulses, 2 dead-zone edges, battery voltage x 100 (version 2). */
static void calibrationSave() {
  uint16_t blob[10] = {CAL_BLOB_VERSION, cal.fwd[1], cal.fwd[2], cal.fwd[3], cal.rev[1], cal.rev[2], cal.rev[3],
                       cal.deadbandFwd, cal.deadbandRev, (uint16_t)(cal.refV * 100 + 0.5f)};
  prefs.putBytes("cal", blob, sizeof blob);
}

static void calibrationLoad() {
  calDefaults();
  uint16_t blob[10] = {};
  const size_t got = prefs.getBytes("cal", blob, sizeof blob);
  const bool v2 = got == sizeof blob && blob[0] == 2;
  const bool v1 = got == 9 * sizeof(uint16_t) && blob[0] == 1;
  if (!v1 && !v2) return;
  const uint16_t p[6] = {blob[1], blob[2], blob[3], blob[4], blob[5], blob[6]};
  const uint16_t db[2] = {blob[7], blob[8]};
  if (!calibrationValid(p, db)) {
    Serial.println(F("[cal] stored calibration invalid: using config.h values"));
    return;
  }
  calibrationApply(p, db, true);
  const float refV = v2 ? blob[9] / 100.0f : 0;
  cal.refV = refV >= 6.0f && refV <= 30.0f ? refV : BATTERY_REF_V;
}

/** Leave calibration mode at once (stop key, e-stop, fault, lost link). */
static void calAbort() {
  if (!calRun.active) return;
  calRun.active = false;
  calRun.exiting = false;
  calRun.out = ESC_STOP_US;
  calRun.target = ESC_STOP_US;
  escWriteUs(ESC_STOP_US);
  Serial.println(F("[cal] stopped"));
}

// ---------------------------------------------------------------- Motor rules (mirror src/device/motorModel.ts)
static bool calMoving() { return calRun.active && fabsf(calRun.out - (float)ESC_STOP_US) >= 0.5f; }
static bool motorRunning() { return motor.output > 0.0005f || calMoving(); }
static bool motorActive() { return motorRunning() || motor.target > 0; }

/** Level the output has actually reached (rounds toward where it came from while ramping). */
static uint8_t reachedLevel() {
  const float eps = 1e-4f;
  float scaled = motor.output * 3.0f;
  float goal = motor.target / 3.0f;
  if (motor.targetDir != motor.dir) goal = 0;  // slowing down to reverse
  int lvl = motor.output >= goal ? (int)ceilf(scaled - eps) : (int)floorf(scaled + eps);
  if (lvl < 0) lvl = 0;
  if (lvl > 3) lvl = 3;
  return (uint8_t)lvl;
}

static void applyCommand(const Cmd &c, Source from) {
  if (from == SRC_APP) motor.lastAppMsgMs = millis();   // every valid app command is a heartbeat
  switch (c.type) {
    case CMD_PING:
      break;
    case CMD_ESTOP:
      calAbort();
      motor.output = 0;          // immediate, no ramp
      motor.target = 0;
      motor.fault = FAULT_ESTOP;
      escWriteUs(ESC_STOP_US);
      Serial.println(F("[motor] EMERGENCY STOP"));
      break;
    case CMD_STOP:
      calAbort();                 // stop always wins, from any source (calibration too)
      motor.target = 0;
      break;
    case CMD_RESET:
      if (!motorRunning() && (motor.fault == FAULT_ESTOP || motor.fault == FAULT_HEARTBEAT || motor.fault == FAULT_STALL ||
                              motor.fault == FAULT_OVERLOAD)) {
        motor.fault = FAULT_NONE;
        Serial.println(F("[motor] fault reset"));
      }
      break;
    case CMD_SET_SPEED:
      if (c.level == 0) {
        calAbort();
        motor.target = 0;
        break;
      }
      if (calRun.active) break;  // calibrating: speed keys do nothing (0 / D / Stop still stop)
      if (motor.fault == FAULT_ESTOP || motor.fault == FAULT_NOT_ARMED || motor.fault == FAULT_BATTERY) break;  // latched / not ready / battery too low
      // After a jam stop, a deliberate new speed request (someone checked the machine) clears it.
      if (motor.fault == FAULT_STALL || motor.fault == FAULT_OVERLOAD) motor.fault = FAULT_NONE;
      // A deliberate new speed request (app back online, or the IR remote at the machine)
      // clears a heartbeat timeout. The e-stop latch above is never cleared this way.
      if (motor.fault == FAULT_HEARTBEAT) motor.fault = FAULT_NONE;
      motor.target = c.level > motor.maxLevel ? motor.maxLevel : c.level;  // the stored limit, whoever asks
#if ESC_REVERSIBLE
      if (c.dir != 0) motor.targetDir = c.dir > 0 ? 1 : -1;  // no dir (IR, keypad, older app): keep it
#endif
      motor.source = from;
      break;
    case CMD_SET_LIMITS: {
      const uint8_t lvl = c.level < 1 ? 1 : c.level > 3 ? 3 : c.level;
      const uint8_t mins = c.maxMin < 1 ? 1 : c.maxMin > TIMER_MAX_MIN ? TIMER_MAX_MIN : c.maxMin;
      if (lvl != motor.maxLevel || mins != motor.maxMin) {
        motor.maxLevel = lvl;
        motor.maxMin = mins;
        saveLimits();
        Serial.printf("[limits] max level %u, keypad timer up to %u min\n", lvl, mins);
      }
      if (motor.target > motor.maxLevel) motor.target = motor.maxLevel;  // a lower limit applies at once
      break;
    }
    case CMD_CAL_START:
      // Only from a standstill with nothing wrong, and only from the app.
      if (from != SRC_APP || calRun.active || motorActive() || motor.fault != FAULT_NONE) break;
      calRun.active = true;
      calRun.exiting = false;
      calRun.target = ESC_STOP_US;
      calRun.out = ESC_STOP_US;
      calRun.side = 0;
      calRun.stoppedSinceMs = millis();
      motor.source = SRC_APP;
      Serial.println(F("[cal] calibration mode"));
      break;
    case CMD_CAL_PULSE: {
      if (!calRun.active || calRun.exiting) break;
#if ESC_REVERSIBLE
      const uint16_t lo = ESC_MIN_US_LIMIT;
#else
      const uint16_t lo = ESC_STOP_US;
#endif
      calRun.target = c.us < lo ? lo : c.us > ESC_MAX_US_LIMIT ? ESC_MAX_US_LIMIT : c.us;
      break;
    }
    case CMD_CAL_SAVE:
      if (!calRun.active || calRun.exiting) break;
      if (!calibrationValid(c.pulses, c.deadband)) {
        Serial.println(F("[cal] values rejected"));
        break;
      }
      calibrationApply(c.pulses, c.deadband, true);
      cal.refV = batteryAvailable && batteryV > 5.0f ? batteryV : BATTERY_REF_V;  // speeds as felt right now
      calibrationSave();
      Serial.printf("[cal] saved: fwd %u/%u/%u (start +%u)\n", cal.fwd[1], cal.fwd[2], cal.fwd[3], cal.deadbandFwd);
      calRun.target = ESC_STOP_US;  // ramp back to stop, then leave calibration
      calRun.exiting = true;
      break;
    case CMD_CAL_END:
      if (!calRun.active) break;
      calRun.target = ESC_STOP_US;
      calRun.exiting = true;
      break;
    case CMD_SET_SENSORS:
      if (c.speedSensor >= 0 && (bool)c.speedSensor != sens.speed) {
        sens.speed = c.speedSensor;
        prefs.putBool("sens_speed", sens.speed);
        Serial.printf("[sensors] speed sensor %s\n", sens.speed ? "on" : "off");
      }
      if (c.resist >= 0 && (bool)c.resist != sens.resist) {
        sens.resist = c.resist;
        prefs.putBool("sens_resist", sens.resist);
        Serial.printf("[sensors] resistance detection %s\n", sens.resist ? "on" : "off");
      }
      break;
    case CMD_CAL_RESET:
      if (calRun.active || motorActive()) break;
      calDefaults();  // also the reference voltage
      prefs.remove("cal");
      Serial.println(F("[cal] factory values (config.h) restored"));
      break;
  }
}

/** Calibration mode step: slew the pulse toward the target, pausing at stop before reversing. */
static void calStep(uint32_t dtMs, uint32_t now) {
  if (motor.fault != FAULT_NONE) {  // battery cut-off or anything else: out at once
    calAbort();
    return;
  }
  if (now - motor.lastAppMsgMs > HEARTBEAT_TIMEOUT_MS) {
    calAbort();
    motor.fault = FAULT_HEARTBEAT;
    Serial.println(F("[cal] heartbeat timeout -> stopped"));
    return;
  }
  const float stop = (float)ESC_STOP_US;
  const int8_t want = calRun.target > ESC_STOP_US ? 1 : calRun.target < ESC_STOP_US ? -1 : 0;
  const int8_t have = calRun.out > stop + 0.25f ? 1 : calRun.out < stop - 0.25f ? -1 : 0;
  float goal = (float)calRun.target;
  if (have != 0 && want != have) goal = stop;  // through stop first
  if (have == 0 && want != 0 && calRun.side != 0 && want != calRun.side && now - calRun.stoppedSinceMs < REVERSE_PAUSE_MS)
    goal = stop;  // stopped, but not long enough to turn the other way yet
  const float step = CAL_SLEW_US_PER_S * dtMs / 1000.0f;
  const float before = calRun.out;
  if (calRun.out < goal) calRun.out = fminf(goal, calRun.out + step);
  else if (calRun.out > goal) calRun.out = fmaxf(goal, calRun.out - step);
  if (fabsf(calRun.out - stop) < 0.25f) {
    if (fabsf(before - stop) >= 0.25f) calRun.stoppedSinceMs = now;
    calRun.out = stop;
  } else {
    calRun.side = calRun.out > stop ? 1 : -1;
  }
  escWriteUs((uint32_t)(calRun.out + 0.5f));
  if (calRun.exiting && calRun.out == stop) {
    calRun.active = false;
    calRun.exiting = false;
    Serial.println(F("[cal] calibration mode ended"));
  }
}

// ---------------------------------------------------------------- Current limit + resistance detection
struct Resist {
  float base[2][4] = {};       // normal current [forward, backward][level], learned per speed
  uint16_t n[2][4] = {};       // samples learned
  uint32_t steadySinceMs = 0;  // at the target speed since
  uint32_t overSinceMs = 0;    // above the resistance threshold since
  uint32_t limitSinceMs = 0;   // above CURRENT_LIMIT_A since
  bool soft = false;           // this episode already slowed the motor
  uint32_t events = 0;         // resistance episodes since boot (the app counts them per session)
} rs;

static void overloadStop(const char *why) {
  motor.output = 0;  // cut at once
  motor.target = 0;
  motor.fault = FAULT_OVERLOAD;
  escWriteUs(ESC_STOP_US);
  rs.overSinceMs = rs.limitSinceMs = 0;
  rs.soft = false;
  Serial.printf("[motor] %s -> stopped\n", why);
}

static void resistLearn(int d, uint8_t lvl, float a) {
  if (rs.n[d][lvl] < RESIST_LEARN_N) {
    rs.base[d][lvl] = (rs.base[d][lvl] * rs.n[d][lvl] + a) / (rs.n[d][lvl] + 1);  // running mean
    rs.n[d][lvl]++;
  } else {
    rs.base[d][lvl] = rs.base[d][lvl] * 0.98f + a * 0.02f;  // slow drift (warm-up, battery)
  }
}

/** Called with each current reading (every 100 ms) while the INA219 is fitted. */
static void resistStep(float a, uint32_t now) {
  const bool driving = motor.output > 0.05f && !calRun.active && motor.fault == FAULT_NONE;
  if (!driving) {
    rs.overSinceMs = rs.limitSinceMs = rs.steadySinceMs = 0;
    rs.soft = false;
    return;
  }
  // Hard limit, always on: protects the motor, the ESC and the sensor itself.
  if (a > CURRENT_LIMIT_A) {
    if (!rs.limitSinceMs) rs.limitSinceMs = now ? now : 1;
    if (now - rs.limitSinceMs >= CURRENT_LIMIT_MS) {
      rs.events++;
      return overloadStop("CURRENT LIMIT");
    }
  } else {
    rs.limitSinceMs = 0;
  }
  if (!sens.resist) return;
  const int d = motor.dir > 0 ? 0 : 1;
  const bool steady = motor.target > 0 && motor.dir == motor.targetDir && fabsf(motor.output - motor.target / 3.0f) < 0.01f;
  if (steady) {
    if (!rs.steadySinceMs) rs.steadySinceMs = now ? now : 1;
  } else {
    rs.steadySinceMs = 0;
  }
  const bool settled = steady && now - rs.steadySinceMs >= RESIST_LEARN_MS;
  // Normal current: this speed's if learned, else the nearest faster one (a higher threshold).
  float base = -1;
  for (int l = motor.target; l <= 3; l++) {
    if (l > 0 && rs.n[d][l] >= RESIST_LEARN_N) {
      base = rs.base[d][l];
      break;
    }
  }
  if (base < 0) {  // still learning this speed
    if (settled) resistLearn(d, motor.target, a);
    return;
  }
  const float threshold = fmaxf(base * RESIST_FACTOR, base + RESIST_MARGIN_A);
  if (a > threshold) {
    if (!rs.overSinceMs) rs.overSinceMs = now ? now : 1;
    const uint32_t over = now - rs.overSinceMs;
    if (over >= RESIST_STOP_MS) {
      if (!rs.soft) rs.events++;
      motor.target = 0;  // ramp down (not a cut: nothing is caught, the leg is resisting)
      motor.fault = FAULT_OVERLOAD;
      rs.overSinceMs = 0;
      rs.soft = false;
      Serial.printf("[motor] resistance for %u ms (%.2f A, normal %.2f A) -> stopping\n", (unsigned)over, a, base);
    } else if (over >= RESIST_SOFT_MS && !rs.soft) {
      rs.soft = true;
      rs.events++;
      if (motor.target > 1) motor.target--;
      Serial.printf("[motor] resistance (%.2f A, normal %.2f A) -> level %u\n", a, base, motor.target);
    }
  } else {
    rs.overSinceMs = 0;
    rs.soft = false;
    if (settled) resistLearn(d, motor.target, a);
  }
}

/** Ramp + heartbeat timeout. Called every ~10 ms. */
static void motorStep(uint32_t dtMs) {
  const uint32_t now = millis();

  if (motor.fault == FAULT_NOT_ARMED && (int32_t)(now - motor.armedAtMs) >= 0) {
    motor.fault = FAULT_NONE;
    Serial.println(F("[esc] armed"));
  }

  if (calRun.active) {
    calStep(dtMs, now);
    return;
  }

  if (motor.source == SRC_APP && motorActive() && motor.fault == FAULT_NONE &&
      now - motor.lastAppMsgMs > HEARTBEAT_TIMEOUT_MS) {
    motor.target = 0;
    motor.fault = FAULT_HEARTBEAT;
    Serial.println(F("[motor] heartbeat timeout -> stopping"));
  }

#if STALL_STOP
  // Jam stop: driven above a third of full output, but no crank pulses for STALL_TIMEOUT_MS.
  static uint32_t drivenSinceMs = 0;
  if (sens.speed && motor.output > 0.3f && motor.fault == FAULT_NONE) {
    if (!drivenSinceMs) drivenSinceMs = now ? now : 1;
    const uint32_t lastPulse = hallLastPulseMs > drivenSinceMs ? hallLastPulseMs : drivenSinceMs;
    if (now - lastPulse > STALL_TIMEOUT_MS) {
      motor.output = 0;  // cut at once: something may be caught
      motor.target = 0;
      motor.fault = FAULT_STALL;
      escWriteUs(ESC_STOP_US);
      Serial.println(F("[motor] JAM: driven but not turning -> stopped"));
    }
  } else {
    drivenSinceMs = 0;
  }
#endif

  float goal = motor.target / 3.0f;
  // Reversing: ramp down to zero, stay stopped REVERSE_PAUSE_MS, then turn the other way.
  if (motor.targetDir != motor.dir) {
    goal = 0;
    if (motor.output <= 0.0005f && now - motor.stoppedSinceMs >= REVERSE_PAUSE_MS) {
      motor.dir = motor.targetDir;
      Serial.printf("[motor] direction now %s\n", motor.dir > 0 ? "forward" : "backward");
    }
  }
  const bool wasRunning = motor.output > 0.0005f;
  if (motor.output < goal) {
    motor.output = fminf(goal, motor.output + RAMP_UP_PER_S * dtMs / 1000.0f);
  } else if (motor.output > goal) {
    motor.output = fmaxf(goal, motor.output - RAMP_DOWN_PER_S * dtMs / 1000.0f);
  }
  if (motor.output < 0.0005f) {
    if (wasRunning) motor.stoppedSinceMs = now;
    motor.output = 0;
  }

  if (motor.fault == FAULT_NOT_ARMED) escWriteUs(ESC_STOP_US);
  else escWriteUs(outputToUs(motor.output, motor.dir));
}

// ---------------------------------------------------------------- State message
static const char *faultName(Fault f) {
  switch (f) {
    case FAULT_ESTOP: return "estop";
    case FAULT_HEARTBEAT: return "heartbeat_timeout";
    case FAULT_NOT_ARMED: return "esc_not_armed";
    case FAULT_BATTERY: return "battery_low";
    case FAULT_STALL: return "stalled";
    case FAULT_OVERLOAD: return "overload";
    default: return nullptr;
  }
}

static const char *sourceName(Source s) {
  return s == SRC_APP ? "app" : s == SRC_IR ? "ir" : s == SRC_KEYPAD ? "keypad" : "none";
}

static String stateJson() {
  JsonDocument doc;
  doc["type"] = "state";
  doc["v"] = 1;
  doc["level"] = reachedLevel();
  doc["target_level"] = motor.target;
  doc["running"] = motorRunning();
  if (rpmAvailable) doc["rpm"] = roundf(rpmValue * 10) / 10;
  else doc["rpm"] = nullptr;
  if (currentAvailable) doc["current"] = roundf(currentValue * 100) / 100;
  else doc["current"] = nullptr;
  const char *f = faultName(motor.fault);
  if (f) doc["fault"] = f;
  else doc["fault"] = nullptr;
  doc["source"] = sourceName(motor.source);
  doc["dir"] = motor.dir > 0 ? "fwd" : "rev";
  doc["target_dir"] = motor.targetDir > 0 ? "fwd" : "rev";
  doc["max_level"] = motor.maxLevel;
  doc["fw"] = FW_VERSION;
  JsonObject sn = doc["sensors"].to<JsonObject>();
  sn["speed"] = sens.speed;
  sn["current"] = sens.current;
  sn["resist"] = sens.resist;
  doc["pulses"] = hallTotal;
  doc["resist_n"] = rs.events;
  doc["reversible"] = ESC_REVERSIBLE ? true : false;
  doc["cal_active"] = calRun.active;
  if (calRun.active) doc["cal_us"] = (int)(calRun.out + 0.5f);
  else doc["cal_us"] = nullptr;
  JsonObject c = doc["cal"].to<JsonObject>();
  JsonArray fwd = c["fwd"].to<JsonArray>();
  JsonArray rev = c["rev"].to<JsonArray>();
  for (int i = 1; i <= 3; i++) {
    fwd.add(cal.fwd[i]);
    rev.add(cal.rev[i]);
  }
  JsonArray db = c["db"].to<JsonArray>();
  db.add(cal.deadbandFwd);
  db.add(cal.deadbandRev);
  c["custom"] = cal.custom;
  if (batteryAvailable) {
    doc["battery_v"] = roundf(batteryV * 10) / 10;
    doc["battery_pct"] = batteryPercent(batteryV);
    doc["battery_low"] = batteryLow;
  } else {
    doc["battery_v"] = nullptr;
    doc["battery_pct"] = nullptr;
  }
  String out;
  serializeJson(doc, out);
  return out;
}

/** Key of the fields whose change triggers an immediate broadcast (not continuous telemetry). */
static uint32_t stateKey() {
  return (uint32_t)reachedLevel() | ((uint32_t)motor.target << 4) | ((uint32_t)motorRunning() << 8) |
         ((uint32_t)motor.fault << 12) | ((uint32_t)motor.source << 16) | ((uint32_t)(motor.dir > 0) << 20) |
         ((uint32_t)(motor.targetDir > 0) << 21) | ((uint32_t)motor.maxLevel << 22) | ((uint32_t)batteryLow << 24) |
         ((uint32_t)calRun.active << 25) | ((uint32_t)cal.custom << 26);
}

static void broadcastState() {
  if (ws.count() == 0) return;
  ws.textAll(stateJson());
}

// ---------------------------------------------------------------- WebSocket
static void handleWsText(AsyncWebSocketClient *client, const uint8_t *data, size_t len) {
  JsonDocument doc;
  if (deserializeJson(doc, data, len)) return;  // malformed: ignored, not a heartbeat
  const char *cmd = doc["cmd"];
  if (!cmd) return;
  Cmd c{CMD_PING, 0, client->id(), 0, 0};
  if (!strcmp(cmd, "ping")) c.type = CMD_PING;
  else if (!strcmp(cmd, "stop")) c.type = CMD_STOP;
  else if (!strcmp(cmd, "estop")) c.type = CMD_ESTOP;
  else if (!strcmp(cmd, "reset")) c.type = CMD_RESET;
  else if (!strcmp(cmd, "set_speed")) {
    if (!doc["level"].is<int>()) return;
    int lvl = doc["level"].as<int>();
    if (lvl < 0 || lvl > 3) return;
    c.type = CMD_SET_SPEED;
    c.level = (uint8_t)lvl;
    const char *dir = doc["dir"] | "";
    if (!strcmp(dir, "fwd")) c.dir = 1;
    else if (!strcmp(dir, "rev")) c.dir = -1;
    else if (*dir) return;  // unknown direction: ignored
  } else if (!strcmp(cmd, "set_limits")) {
    if (!doc["max_level"].is<int>() || !doc["max_min"].is<int>()) return;
    const int lvl = doc["max_level"].as<int>(), mins = doc["max_min"].as<int>();
    if (lvl < 1 || lvl > 3 || mins < 1 || mins > TIMER_MAX_MIN) return;
    c.type = CMD_SET_LIMITS;
    c.level = (uint8_t)lvl;
    c.maxMin = (uint8_t)mins;
  } else if (!strcmp(cmd, "set_sensors")) {
    c.type = CMD_SET_SENSORS;
    if (doc["speed"].is<bool>()) c.speedSensor = doc["speed"].as<bool>() ? 1 : 0;
    if (doc["resist"].is<bool>()) c.resist = doc["resist"].as<bool>() ? 1 : 0;
  } else if (!strcmp(cmd, "cal_start")) {
    c.type = CMD_CAL_START;
  } else if (!strcmp(cmd, "cal_end")) {
    c.type = CMD_CAL_END;
  } else if (!strcmp(cmd, "cal_reset")) {
    c.type = CMD_CAL_RESET;
  } else if (!strcmp(cmd, "cal_pulse")) {
    if (!doc["us"].is<int>()) return;
    const int us = doc["us"].as<int>();
    if (us < 1000 || us > 2000) return;  // clamped to the hard limits in applyCommand
    c.type = CMD_CAL_PULSE;
    c.us = (uint16_t)us;
  } else if (!strcmp(cmd, "cal_save")) {
    JsonArrayConst fwd = doc["fwd"], rev = doc["rev"], db = doc["db"];
    if (fwd.size() != 3 || rev.size() != 3 || db.size() != 2) return;
    for (int i = 0; i < 3; i++) {
      if (!fwd[i].is<int>() || !rev[i].is<int>()) return;
      c.pulses[i] = (uint16_t)constrain(fwd[i].as<int>(), 0, 3000);
      c.pulses[i + 3] = (uint16_t)constrain(rev[i].as<int>(), 0, 3000);
    }
    for (int i = 0; i < 2; i++) {
      if (!db[i].is<int>()) return;
      c.deadband[i] = (uint16_t)constrain(db[i].as<int>(), 0, 1000);
    }
    c.type = CMD_CAL_SAVE;
  } else {
    return;  // unknown command: ignored
  }
  // E-stop must never be dropped: if the queue is full, wait briefly for space.
  xQueueSend(cmdQueue, &c, c.type == CMD_ESTOP ? pdMS_TO_TICKS(20) : 0);
}

static void onWsEvent(AsyncWebSocket *, AsyncWebSocketClient *client, AwsEventType type, void *arg, uint8_t *data,
                      size_t len) {
  switch (type) {
    case WS_EVT_CONNECT: {
      Serial.printf("[ws] client %u connected (%u total)\n", client->id(), ws.count());
      Cmd c{CMD_PING, 0, client->id()};  // loop() answers with the current state
      xQueueSend(cmdQueue, &c, 0);
      break;
    }
    case WS_EVT_DISCONNECT:
      Serial.printf("[ws] client %u disconnected\n", client->id());
      break;
    case WS_EVT_DATA: {
      AwsFrameInfo *info = (AwsFrameInfo *)arg;
      if (info->final && info->index == 0 && info->len == len && info->opcode == WS_TEXT) {
        handleWsText(client, data, len);
      }
      break;
    }
    default:
      break;
  }
}

// ---------------------------------------------------------------- IR remote
static void pollIr() {
  if (!IrReceiver.decode()) return;
  const IRData &d = IrReceiver.decodedIRData;
  if (!(d.flags & IRDATA_FLAGS_IS_REPEAT) && d.protocol != UNKNOWN) {
    Serial.printf("[ir] IR command 0x%02X (protocol %s)\n", d.command, getProtocolString(d.protocol));
    Cmd c{CMD_PING, 0, 0};
    bool known = true;
    switch (d.command) {
      case IR_KEY_0: c.type = CMD_STOP; break;
      case IR_KEY_1: c.type = CMD_SET_SPEED; c.level = 1; break;
      case IR_KEY_2: c.type = CMD_SET_SPEED; c.level = 2; break;
      case IR_KEY_3: c.type = CMD_SET_SPEED; c.level = 3; break;
      default: known = false;
    }
    if (known) {
      applyCommand(c, SRC_IR);
      broadcastState();
    }
  }
  IrReceiver.resume();
}

static volatile bool motorIdle = true;  // written by loop(): stopped, not calibrating, not updating

// ---------------------------------------------------------------- Home Wi-Fi / phone hotspot (optional)
// The machine can also join another Wi-Fi (home router or the phone's own hotspot), so the phone
// keeps its internet while it uses the machine. The MOTION-X access point always stays on.
// Joining moves the radio to that network's channel, which briefly drops phones on MOTION-X, so
// attempts are made only while the motor is stopped and the driver's own reconnecting is off.
#define STA_TRY_MS    15000   // give up an attempt after this long
#define STA_RETRY_MS  20000   // first retry after this long; doubles up to STA_RETRY_MAX_MS
#define STA_RETRY_MAX_MS 300000
static char staSsid[33] = "";
static char staPass[65] = "";
static bool staTrying = false;
static uint32_t staTryStartMs = 0;
static uint32_t staLastTryMs = 0;
static bool staWasConnected = false;
static uint32_t staRetryMs = STA_RETRY_MS;
// Requests from the web server task, applied in loop().
static volatile bool staSaveRequest = false, staForgetRequest = false, scanRequest = false, staRetryRequest = false;
static char staNewSsid[33] = "", staNewPass[65] = "";

static bool staConnected() { return staSsid[0] && WiFi.status() == WL_CONNECTED; }

/** For the LCD: the joined network and the machine's address on it. */
static bool homeWifiInfo(char *ssid, size_t n, char *ip, size_t m) {
  if (!staConnected()) return false;
  snprintf(ssid, n, "%s", staSsid);
  snprintf(ip, m, "%s", WiFi.localIP().toString().c_str());
  return true;
}

static void staBegin(uint32_t now) {
  if (!staSsid[0]) return;
  if (WiFi.getMode() != WIFI_AP_STA) WiFi.mode(WIFI_AP_STA);
  WiFi.setAutoReconnect(false);
  WiFi.begin(staSsid, staPass[0] ? staPass : nullptr);
  staTrying = true;
  staTryStartMs = now;
  staLastTryMs = now;
  Serial.printf("[wifi] joining \"%s\"...\n", staSsid);
}

/**
 * `idle`: motor stopped, nothing updating. Automatic retries also wait until no phone is on the
 * MOTION-X access point (someone using it would be disturbed); "Try now" in the app forces one.
 */
static void staStep(uint32_t now, bool idle) {
  if (staForgetRequest) {
    staForgetRequest = false;
    staSsid[0] = staPass[0] = 0;
    prefs.remove("sta_ssid");
    prefs.remove("sta_pass");
    WiFi.disconnect(false, true);
    staTrying = staWasConnected = false;
    Serial.println(F("[wifi] other network forgotten"));
  }
  if (staSaveRequest && idle) {
    staSaveRequest = false;
    snprintf(staSsid, sizeof staSsid, "%s", staNewSsid);
    snprintf(staPass, sizeof staPass, "%s", staNewPass);
    prefs.putString("sta_ssid", staSsid);
    prefs.putString("sta_pass", staPass);
    WiFi.disconnect(false, true);
    staWasConnected = false;
    staRetryMs = STA_RETRY_MS;
    staBegin(now);
  }
  if (staRetryRequest && idle) {
    staRetryRequest = false;
    if (staSsid[0] && !staTrying && WiFi.status() != WL_CONNECTED) staBegin(now);
  }
  if (scanRequest && idle) {
    scanRequest = false;
    if (WiFi.getMode() != WIFI_AP_STA) WiFi.mode(WIFI_AP_STA);
    WiFi.scanNetworks(true, false);
  }
  if (!staSsid[0]) return;
  const bool up = WiFi.status() == WL_CONNECTED;
  if (up) {
    staTrying = false;
    staRetryMs = STA_RETRY_MS;
    if (!staWasConnected) {
      staWasConnected = true;
      Serial.printf("[wifi] joined \"%s\": open http://%s (or http://motionx.local)\n", staSsid, WiFi.localIP().toString().c_str());
    }
    return;
  }
  if (staWasConnected) {
    staWasConnected = false;
    Serial.printf("[wifi] lost \"%s\"\n", staSsid);
  }
  if (staTrying && now - staTryStartMs > STA_TRY_MS) {
    WiFi.disconnect(false, false);  // stop searching: it disturbs the MOTION-X access point
    staTrying = false;
    staRetryMs = staRetryMs * 2 > STA_RETRY_MAX_MS ? STA_RETRY_MAX_MS : staRetryMs * 2;
    Serial.println(F("[wifi] not found; will try again while the motor is stopped"));
  }
  if (!staTrying && idle && WiFi.softAPgetStationNum() == 0 && now - staLastTryMs > staRetryMs) staBegin(now);
}

static const char *staStatusName() {
  if (!staSsid[0]) return "off";
  if (WiFi.status() == WL_CONNECTED) return "connected";
  return staTrying ? "connecting" : "waiting";
}

static void sendJson(AsyncWebServerRequest *r, int code, JsonDocument &doc) {
  String out;
  serializeJson(doc, out);
  r->send(code, "application/json", out);
}

static void setupWifiApi() {
  server.on("/api/wifi", HTTP_GET, [](AsyncWebServerRequest *r) {
    JsonDocument doc;
    if (staSsid[0]) doc["saved"] = staSsid;
    else doc["saved"] = nullptr;
    doc["status"] = staStatusName();
    if (staConnected()) {
      doc["ip"] = WiFi.localIP().toString();
      doc["rssi"] = WiFi.RSSI();
    } else doc["ip"] = nullptr;
    doc["host"] = "motionx.local";
    doc["ap_ip"] = WiFi.softAPIP().toString();
    sendJson(r, 200, doc);
  });
  server.on("/api/wifi/scan", HTTP_GET, [](AsyncWebServerRequest *r) {
    JsonDocument doc;
    const int n = WiFi.scanComplete();
    if (n == WIFI_SCAN_RUNNING || scanRequest) {
      doc["scanning"] = true;
    } else if (n < 0) {
      if (!motorIdle) {
        doc["error"] = "motor_running";
        return sendJson(r, 409, doc);
      }
      scanRequest = true;  // loop() starts it
      doc["scanning"] = true;
    } else {
      JsonArray list = doc["networks"].to<JsonArray>();
      for (int i = 0; i < n && list.size() < 20; i++) {
        const String name = WiFi.SSID(i);
        if (!name.length()) continue;
        bool dup = false;
        for (JsonVariant v : list) dup = dup || name == v["ssid"].as<const char *>();
        if (dup) continue;
        JsonObject o = list.add<JsonObject>();
        o["ssid"] = name;
        o["rssi"] = WiFi.RSSI(i);
        o["open"] = WiFi.encryptionType(i) == WIFI_AUTH_OPEN;
      }
      WiFi.scanDelete();
      doc["scanning"] = false;
    }
    sendJson(r, 200, doc);
  });
  server.on("/api/wifi", HTTP_POST, [](AsyncWebServerRequest *r) {
    JsonDocument doc;
    const String ssid = r->hasParam("ssid", true) ? r->getParam("ssid", true)->value() : "";
    const String pass = r->hasParam("pass", true) ? r->getParam("pass", true)->value() : "";
    if (ssid.length() < 1 || ssid.length() > 32 || (pass.length() > 0 && pass.length() < 8) || pass.length() > 63) {
      doc["ok"] = false;
      doc["error"] = "invalid";
      return sendJson(r, 400, doc);
    }
    if (!motorIdle) {
      doc["ok"] = false;
      doc["error"] = "motor_running";
      return sendJson(r, 409, doc);
    }
    snprintf(staNewSsid, sizeof staNewSsid, "%s", ssid.c_str());
    snprintf(staNewPass, sizeof staNewPass, "%s", pass.c_str());
    staSaveRequest = true;
    doc["ok"] = true;
    sendJson(r, 200, doc);
  });
  server.on("/api/wifi/retry", HTTP_POST, [](AsyncWebServerRequest *r) {
    JsonDocument doc;
    if (!motorIdle) {
      doc["ok"] = false;
      doc["error"] = "motor_running";
      return sendJson(r, 409, doc);
    }
    staRetryRequest = true;
    doc["ok"] = true;
    sendJson(r, 200, doc);
  });
  server.on("/api/wifi/forget", HTTP_POST, [](AsyncWebServerRequest *r) {
    staForgetRequest = true;
    JsonDocument doc;
    doc["ok"] = true;
    sendJson(r, 200, doc);
  });
}

// ---------------------------------------------------------------- On-machine panel (LCD + keypad)
static uint32_t appClientCount() { return ws.count(); }
#include "panel.h"

// ---------------------------------------------------------------- Telemetry
static void IRAM_ATTR onHallPulse() {
  uint32_t now = micros();
  if (now - hallLastUs >= SPEED_MIN_PULSE_MS * 1000UL) {
    hallPulses++;
    hallTotal++;
    hallLastUs = now;
    hallLastPulseMs = millis();
  }
}

/** Every 100 ms: current (resistance detection needs it often). */
static void fastTelemetry(uint32_t now) {
  float a;
  if (sens.current && ina219::readCurrent(a)) {
    a = fabsf(a);
    currentValue = currentAvailable ? currentValue * 0.5f + a * 0.5f : a;  // light smoothing
    currentAvailable = true;
    resistStep(currentValue, now);
  }
}

/** Every second: speed, battery. */
static void updateTelemetry(uint32_t dtMs) {
  noInterrupts();
  uint32_t pulses = hallPulses;
  hallPulses = 0;
  interrupts();
  if (sens.speed) {
    float instant = dtMs ? (pulses * 60000.0f) / (HALL_PULSES_PER_REV * (float)dtMs) : 0;
    rpmValue = rpmAvailable ? rpmValue * 0.6f + instant * 0.4f : instant;  // light smoothing
    rpmAvailable = true;
  } else {
    rpmAvailable = false;
  }
  float busV;
  if (sens.current && ina219::readBusVoltage(busV) && busV > 3.0f) {
    batteryStep(batteryAvailable ? batteryV * 0.7f + busV * 0.3f : busV, millis());  // INA219: no divider needed
    return;
  }
#if USE_BATTERY
  uint32_t mv = 0;
  for (int i = 0; i < 16; i++) mv += analogReadMilliVolts(PIN_BATTERY);  // calibrated ADC
  const float v = (mv / 16.0f / 1000.0f) * BATTERY_DIVIDER * BATTERY_CAL;
  batteryStep(batteryAvailable ? batteryV * 0.7f + v * 0.3f : v, millis());  // light smoothing
#endif
}

// ---------------------------------------------------------------- Updates over Wi-Fi
// POST /api/update?target=firmware|app with the file (multipart). Firmware goes to the spare OTA
// slot, so a failed upload leaves the old firmware running; the app image replaces LittleFS. The
// motor must be stopped and stays stopped during the upload. /update is a page built into the
// firmware, so it works even when the app files are missing or broken.
static volatile bool otaBusy = false;
static volatile uint32_t otaLastDataMs = 0;
static volatile uint32_t rebootAtMs = 0;
static AsyncWebServerRequest *otaOwner = nullptr;
static bool otaApp = false;
static String otaError;

static const char UPDATE_PAGE[] PROGMEM = R"HTML(<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>MOTION-X update</title><style>
body{font-family:system-ui,sans-serif;margin:0;background:#f4f6fa;color:#0f172a}main{max-width:520px;margin:0 auto;padding:20px}
h1{font-size:22px;margin:0 0 4px}.card{background:#fff;border:1px solid #dde3ec;border-radius:12px;padding:16px;margin:14px 0}
h2{font-size:17px;margin:0 0 8px}p{margin:6px 0;color:#475569}input{margin:8px 0;width:100%}
button{background:#1f57b0;color:#fff;border:0;border-radius:8px;padding:12px 16px;font-size:16px;width:100%}
button:disabled{opacity:.5}progress{width:100%;height:14px}.msg{font-weight:600}.err{color:#a51818}.ok{color:#166534}a{color:#1f57b0}
</style></head><body><main><h1>MOTION-X machine update</h1><p id="ver">Firmware: ...</p>
<p>Keep the machine switched on and the phone near it. The motor must be stopped.</p>
<div class="card"><h2>1. App (motionx-app.bin)</h2><input type="file" id="fa" accept=".bin"><button id="ba">Upload app</button></div>
<div class="card"><h2>2. Firmware (motionx-firmware.bin)</h2><p>The machine restarts when it is done (about 20 s).</p>
<input type="file" id="ff" accept=".bin"><button id="bf">Upload firmware</button></div>
<progress id="pr" max="100" value="0" hidden></progress><p id="m" class="msg"></p><p><a href="/">Open the app</a></p></main><script>
const $=i=>document.getElementById(i),m=$('m');
fetch('/api/info').then(r=>r.json()).then(j=>{$('ver').textContent='Firmware: '+j.fw+(j.app?'':' (app files missing)')}).catch(()=>{});
function up(t,inp,btn){const f=inp.files[0];if(!f){m.className='msg err';m.textContent='Choose the file first.';return}
const fd=new FormData();fd.append('file',f,f.name);const x=new XMLHttpRequest();x.open('POST','/api/update?target='+t);
$('pr').hidden=false;btn.disabled=true;m.className='msg';m.textContent='Uploading...';
x.upload.onprogress=e=>{if(e.lengthComputable)$('pr').value=Math.round(e.loaded*100/e.total)};
x.onload=()=>{btn.disabled=false;let j={};try{j=JSON.parse(x.responseText)}catch(e){}
if(x.status==200){m.className='msg ok';m.textContent=t=='firmware'?'Done. The machine is restarting; reconnect to the MOTION-X Wi-Fi.':'Done. The new app is installed.'}
else{m.className='msg err';m.textContent='Failed: '+(j.error||x.status)}};
x.onerror=()=>{btn.disabled=false;m.className='msg err';m.textContent='Connection lost during the upload. Try again.'};x.send(fd)}
$('ba').onclick=()=>up('app',$('fa'),$('ba'));$('bf').onclick=()=>up('firmware',$('ff'),$('bf'));
</script></body></html>)HTML";

static bool appFilesPresent() { return LittleFS.exists("/index.html.gz") || LittleFS.exists("/index.html"); }

static void otaFail(const String &why) {
  if (otaError.length() == 0) otaError = why;
}

/** Called with each piece of the uploaded file (async_tcp task). */
static void onUpdateUpload(AsyncWebServerRequest *r, const String &, size_t index, uint8_t *data, size_t len, bool final) {
  if (index == 0) {
    if (otaBusy) return;  // another upload is running: this request gets "busy"
    otaOwner = r;
    otaError = "";
    otaApp = r->hasParam("target") && r->getParam("target")->value() == "app";
    if (!motorIdle) return otaFail("motor_running");
    // Check the first bytes so the wrong file is never written.
    if (!otaApp && (len < 1 || data[0] != 0xE9)) return otaFail("not_firmware");
    if (otaApp && (len < 16 || memcmp(data + 8, "littlefs", 8) != 0)) return otaFail("not_app_image");
    otaBusy = true;
    otaLastDataMs = millis();
    if (otaApp) LittleFS.end();
    if (!Update.begin(UPDATE_SIZE_UNKNOWN, otaApp ? U_SPIFFS : U_FLASH)) {
      otaFail(Update.errorString());
      otaBusy = false;
      if (otaApp) LittleFS.begin(false);
      return;
    }
    Serial.printf("[update] receiving %s\n", otaApp ? "app" : "firmware");
  }
  if (r != otaOwner || !otaBusy || otaError.length()) return;
  otaLastDataMs = millis();
  if (Update.write(data, len) != len) {
    otaFail(Update.errorString());
    Update.abort();
    return;
  }
  if (final && !Update.end(true)) otaFail(Update.errorString());
}

/** Called once the whole request has arrived. */
static void onUpdateDone(AsyncWebServerRequest *r) {
  if (r != otaOwner) {
    r->send(409, "application/json", "{\"ok\":false,\"error\":\"busy\"}");
    return;
  }
  const bool app = otaApp;
  const bool ok = otaError.length() == 0 && otaBusy && !Update.hasError() && Update.isFinished();
  if (otaBusy && !Update.isFinished()) Update.abort();
  otaBusy = false;
  otaOwner = nullptr;
  if (app) LittleFS.begin(false);
  if (!ok) {
    String err = otaError.length() ? otaError : String("incomplete");
    err.replace("\"", "'");
    Serial.printf("[update] failed: %s\n", err.c_str());
    r->send(err == "motor_running" ? 409 : 400, "application/json", "{\"ok\":false,\"error\":\"" + err + "\"}");
    return;
  }
  Serial.printf("[update] %s installed\n", app ? "app" : "firmware");
  r->send(200, "application/json", app ? "{\"ok\":true,\"restart\":false}" : "{\"ok\":true,\"restart\":true}");
  if (!app) rebootAtMs = millis() + 1500;  // let the answer reach the phone first
}

/** loop(): keep the motor stopped while updating, give up on a stalled upload, restart when done. */
static void updateStep(uint32_t now) {
  motorIdle = !motorRunning() && motor.target == 0 && !calRun.active;
  if (otaBusy) {
    motor.target = 0;
    if (now - otaLastDataMs > 20000) {  // phone left mid-upload
      Update.abort();
      otaError = "timeout";
      otaBusy = false;
      otaOwner = nullptr;
      if (otaApp) LittleFS.begin(false);
      Serial.println(F("[update] upload stalled: cancelled"));
    }
  }
  if (rebootAtMs && (int32_t)(now - rebootAtMs) >= 0) {
    escWriteUs(ESC_STOP_US);
    Serial.println(F("[update] restarting into the new firmware"));
    Serial.flush();
    delay(100);
    ESP.restart();
  }
}

// ---------------------------------------------------------------- Setup
void setup() {
  Serial.begin(115200);
  delay(50);
  Serial.printf("\n\nMOTION-X firmware %s\nNot a medical device. Prototype. Use under supervision.\n", FW_VERSION);
  Serial.flush();

  // 1) Motor first: stopped, ESC arming.
  escBegin();
  motor.armedAtMs = millis() + ESC_ARM_MS;
  Serial.printf("[esc] arming: holding %u us for %u ms\n", ESC_STOP_US, ESC_ARM_MS);
  Serial.flush();

  cmdQueue = xQueueCreate(16, sizeof(Cmd));

  // Limits from the therapist's plan, kept across power cycles.
  prefs.begin("motionx", false);
  motor.maxLevel = prefs.getUChar("max_level", 3);
  motor.maxMin = prefs.getUChar("max_min", TIMER_MAX_MIN);
  if (motor.maxLevel < 1 || motor.maxLevel > 3) motor.maxLevel = 3;
  if (motor.maxMin < 1 || motor.maxMin > TIMER_MAX_MIN) motor.maxMin = TIMER_MAX_MIN;
  Serial.printf("[limits] max level %u, keypad timer up to %u min\n", motor.maxLevel, motor.maxMin);
  calibrationLoad();
  Serial.printf("[cal] %s: fwd %u/%u/%u start +%u, rev %u/%u/%u start -%u\n", cal.custom ? "calibrated" : "factory",
                cal.fwd[1], cal.fwd[2], cal.fwd[3], cal.deadbandFwd, cal.rev[1], cal.rev[2], cal.rev[3], cal.deadbandRev);

  // 2) Sensors. The speed input is always watched (the app shows pulses to test it); it is used
  //    for rpm and the jam stop only once switched on in the app.
  sens.speed = prefs.getBool("sens_speed", false);
  sens.resist = prefs.getBool("sens_resist", true);
  pinMode(PIN_HALL, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(PIN_HALL), onHallPulse, FALLING);
  Serial.printf("[sensors] speed sensor %s (GPIO %d)\n", sens.speed ? "on" : "off (switch on in the app)", PIN_HALL);
  Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL);
  Wire.setClock(100000);
#if USE_LCD
  panel::lcdBegin();
#endif
#if USE_KEYPAD
  panel::keypadBegin();
  Serial.println(F("[keypad] ready: 1-3 speed, 0/D stop, A timer, B Wi-Fi, C info"));
#endif
  sens.current = ina219::begin();
  if (sens.current) Serial.printf("[sensors] INA219 found at 0x%02X: current, battery voltage, resistance detection %s\n", ina219::addr, sens.resist ? "on" : "off");
  else Serial.println(F("[sensors] no INA219 (current = null)"));

#if USE_BATTERY
  analogSetPinAttenuation(PIN_BATTERY, ADC_11db);
  Serial.println(F("[battery] monitoring enabled"));
#endif

  // 3) IR receiver.
  IrReceiver.begin(PIN_IR, DISABLE_LED_FEEDBACK);

  // 4) Wi-Fi access point. The radio start draws a current spike; reduced TX power and a
  //    short settle delay help boards on weak USB supplies. Logs are flushed so a brownout
  //    reset still shows how far startup got.
  Serial.println(F("[wifi] starting radio..."));
  Serial.flush();
  delay(200);
  snprintf(staSsid, sizeof staSsid, "%s", prefs.getString("sta_ssid", "").c_str());
  snprintf(staPass, sizeof staPass, "%s", prefs.getString("sta_pass", "").c_str());
  WiFi.setHostname("motionx");  // shown in the phone hotspot's / router's list of devices
  WiFi.mode(staSsid[0] ? WIFI_AP_STA : WIFI_AP);
  WiFi.setTxPower(AP_TX_POWER);
  WiFi.softAP(AP_SSID, AP_PASSWORD, AP_CHANNEL, 0, AP_MAX_CLIENTS);
  WiFi.setTxPower(AP_TX_POWER);
  WiFi.setSleep(false);  // lower latency for the heartbeat
  IPAddress ip = WiFi.softAPIP();
  Serial.printf("[wifi] AP \"%s\" at %s\n", AP_SSID, ip.toString().c_str());

  // Answer every DNS name with our IP so phones find the app.
  dns.start(53, "*", ip);
  if (MDNS.begin("motionx")) MDNS.addService("http", "tcp", 80);
  staBegin(millis());  // also join the saved home Wi-Fi / phone hotspot, if any

  // 5) Files + WebSocket.
  if (!LittleFS.begin(false)) {
    Serial.println(F("[fs] LittleFS not found. Upload the web app: see docs/firmware.md (uploadfs)."));
  }
  ws.onEvent(onWsEvent);
  server.addHandler(&ws);

  // Phone "is there internet?" checks: answer "yes" so the phone stays on this Wi-Fi.
  server.on("/generate_204", HTTP_GET, [](AsyncWebServerRequest *r) { r->send(204); });
  server.on("/gen_204", HTTP_GET, [](AsyncWebServerRequest *r) { r->send(204); });
  server.on("/hotspot-detect.html", HTTP_GET, [](AsyncWebServerRequest *r) {
    r->send(200, "text/html", "<HTML><HEAD><TITLE>Success</TITLE></HEAD><BODY>Success</BODY></HTML>");
  });
  server.on("/connecttest.txt", HTTP_GET, [](AsyncWebServerRequest *r) {
    r->send(200, "text/plain", "Microsoft Connect Test");
  });

  // Bench-test helper: current state as JSON (curl http://192.168.4.1/api/state).
  server.on("/api/state", HTTP_GET, [](AsyncWebServerRequest *r) {
    r->send(200, "application/json", stateJson());
  });

  // Updates over Wi-Fi: the page is part of the firmware, so it works without the app files.
  server.on("/update", HTTP_GET, [](AsyncWebServerRequest *r) { r->send(200, "text/html", UPDATE_PAGE); });
  server.on("/api/info", HTTP_GET, [](AsyncWebServerRequest *r) {
    String j = String("{\"fw\":\"") + FW_VERSION + "\",\"app\":" + (appFilesPresent() ? "true" : "false") + "}";
    r->send(200, "application/json", j);
  });
  server.on("/api/update", HTTP_POST, onUpdateDone, onUpdateUpload);
  setupWifiApi();

  // Web app (files are stored gzipped: index.html.gz etc.; served with Content-Encoding: gzip).
  server.serveStatic("/", LittleFS, "/").setDefaultFile("index.html").setCacheControl("no-cache");
  server.onNotFound([](AsyncWebServerRequest *r) { r->redirect(appFilesPresent() ? "/" : "/update"); });
  server.begin();
  Serial.println(F("[http] ready: open http://192.168.4.1"));
}

// ---------------------------------------------------------------- Loop
void loop() {
  static uint32_t lastStepMs = millis();
  static uint32_t lastBroadcastMs = 0;
  static uint32_t lastTelemetryMs = 0;
  static uint32_t lastKey = 0xFFFFFFFF;
  static uint32_t lastCleanupMs = 0;

  dns.processNextRequest();

  // Apply queued WebSocket commands (each one is also a heartbeat).
  Cmd c;
  bool answered = false;
  while (xQueueReceive(cmdQueue, &c, 0) == pdTRUE) {
    if (otaBusy && (c.type == CMD_SET_SPEED || c.type == CMD_CAL_START)) c.type = CMD_PING;  // updating: no motion
    applyCommand(c, SRC_APP);
    answered = true;
  }

  pollIr();

  const uint32_t now = millis();
#if USE_KEYPAD
  if (panel::keypadPoll(now)) broadcastState();
#endif
  panel::tick(now);
  updateStep(now);
  staStep(now, motorIdle && !otaBusy);
  const uint32_t dt = now - lastStepMs;
  if (dt >= 10) {
    motorStep(dt);
    lastStepMs = now;
  }

  static uint32_t lastFastMs = 0;
  if (now - lastFastMs >= 100) {
    fastTelemetry(now);
    lastFastMs = now;
  }
  if (now - lastTelemetryMs >= 1000) {
    updateTelemetry(now - lastTelemetryMs);
    lastTelemetryMs = now;
  }

  // Broadcast on any change, after every command (protocol: the device answers), and once a second.
  const uint32_t key = stateKey();
  if (key != lastKey || answered || now - lastBroadcastMs >= STATE_INTERVAL_MS) {
    if (key != lastKey) Serial.printf("[state] %s\n", stateJson().c_str());
    broadcastState();
    lastKey = key;
    lastBroadcastMs = now;
  }

#if USE_LCD
  panel::lcdUpdate(now);
#endif

  if (now - lastCleanupMs >= 1000) {
    ws.cleanupClients(AP_MAX_CLIENTS);
    lastCleanupMs = now;
  }
}
