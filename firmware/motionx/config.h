// =====================================================================================
//  MOTION-X firmware configuration
//  >>> Everything you need to calibrate is in this file. <<<
//
//  Not a medical device. Prototype. Use under supervision.
//  Start with the motor DISCONNECTED from the mechanism (see docs/firmware.md).
// =====================================================================================
#pragma once

// ---------------------------------------------------------------- Wi-Fi access point
#define AP_SSID      "MOTION-X"
#define AP_PASSWORD  "motionx123"   // CHANGE ME. 8+ characters. Put it on a label on the machine.
#define AP_CHANNEL   6
#define AP_MAX_CLIENTS 4            // phone + laptop + spare
// Transmit power. 11 dBm covers a room and keeps the start-up current spike small
// (helps on weak USB supplies). Options: WIFI_POWER_8_5dBm ... WIFI_POWER_19_5dBm.
#define AP_TX_POWER  WIFI_POWER_11dBm

// ---------------------------------------------------------------- Pins (CHANGE to match your wiring)
#define PIN_ESC      18   // ESC signal wire (servo-style PWM)
#define PIN_IR       14   // IR receiver OUT pin (e.g. VS1838B / TSOP38238). 14 = the working prototype wiring
#define PIN_HALL     27   // speed sensor OUT (FC-51 IR sensor, LM393 slotted sensor or hall; active LOW)
#define PIN_I2C_SDA  21   // I2C bus: 16x2 LCD backpack, INA219 current sensor
#define PIN_I2C_SCL  22

// ---------------------------------------------------------------- ESC pulse widths (CALIBRATE)
// The prototype's ESC is BIDIRECTIONAL: 1500 us = stop, above 1500 = forward, BELOW 1500 = REVERSE.
// (Never set ESC_STOP_US to 1000 on this ESC: that is full reverse.)
// For a one-way ESC instead: ESC_STOP_US 1000, levels ~1080/1120/1160, ESC_MAX_US_LIMIT 1300.
// Values below are the ones proven with the IR remote sketch. Change in small steps (5-10 us).
#define ESC_FREQ_HZ        50       // 50 Hz servo frame (20 ms)
#define ESC_STOP_US        1500     // motor stopped (also used during arming); bidirectional ESC neutral
#define ESC_MAX_US_LIMIT   1640     // hard ceiling: the firmware never outputs more than this
#define ESC_ARM_MS         4000     // hold ESC_STOP_US this long after boot so the ESC arms

// Pulse width reached at each speed level (index 0 = stop, must equal ESC_STOP_US).
// Between levels the output is ramped smoothly (see RAMP_* below).
static const uint16_t LEVEL_PULSE_US[4] = {
  ESC_STOP_US,  // 0: stop
  1600,         // 1: Gentle   <- calibrate: the lowest pulse where the motor turns smoothly
  1615,         // 2: Steady
  1625          // 3: Brisk
};

// ---------------------------------------------------------------- Backward (bidirectional ESC only)
// Set ESC_REVERSIBLE 0 for a one-way ESC: backward requests are then ignored (always forward).
// Before reversing, the motor ramps to a stop and stays stopped REVERSE_PAUSE_MS. It never
// reverses while moving. Calibrate the backward pulses like the forward ones (mirror images
// of 1600/1615/1625 around 1500 to start with) with the motor unloaded.
#define ESC_REVERSIBLE     1
#define ESC_MIN_US_LIMIT   1360     // hard floor: never below this (the backward ceiling)
#define REVERSE_PAUSE_MS   1000
static const uint16_t LEVEL_PULSE_REV_US[4] = {
  ESC_STOP_US,  // 0: stop
  1400,         // 1: Gentle backward   <- calibrate
  1385,         // 2: Steady backward
  1375          // 3: Brisk backward
};

// ---------------------------------------------------------------- Safety (matches docs/protocol.md)
#define RAMP_UP_PER_S      0.25f    // max output change per second when speeding up (stop -> level 3 >= 4 s)
#define RAMP_DOWN_PER_S    0.33f    // max output change per second when slowing / stopping (level 3 -> stop ~3 s)
#define HEARTBEAT_TIMEOUT_MS 2000   // app silent this long while it controls the motor -> stop
#define STATE_INTERVAL_MS  1000     // periodic state broadcast

// ---------------------------------------------------------------- IR remote key codes (CALIBRATE)
// Defaults are the NEC "command" bytes of the common 21-key "Car MP3" remote.
// To find yours: open Serial Monitor at 115200 baud, press a key, read "IR command 0x..".
#define IR_KEY_0  0x16    // stop
#define IR_KEY_1  0x0C    // level 1
#define IR_KEY_2  0x18    // level 2
#define IR_KEY_3  0x5E    // level 3

// ---------------------------------------------------------------- Speed sensor (firmware 0.12)
// FC-51 IR sensor facing a white mark on the crank (or an LM393 slotted sensor / hall sensor).
// Power it from 3.3 V: its output must not exceed 3.3 V. It is switched ON in the app (Settings ->
// Machine setup -> Sensors) once fitted, so the same firmware works on machines without one.
#define HALL_PULSES_PER_REV 1       // marks on the crank (slots in the disc, magnets)
#define SPEED_MIN_PULSE_MS 150      // ignore pulses closer than this (edge flicker; allows up to 400 rpm)
// Jam stop (needs the speed sensor): the motor is driven but the crank does not turn for this
// long -> output cut at once, fault "stalled". A deliberate speed key or the app clears it.
#define STALL_STOP         1
#define STALL_TIMEOUT_MS   3000

// ---------------------------------------------------------------- Current sensor: INA219 (firmware 0.12)
// Found automatically on the I2C bus (no setting). Wired in the battery + line to the ESC:
// battery + -> VIN+, VIN- -> ESC +. Also gives the battery voltage (no divider needed).
#define INA219_SHUNT_OHMS  0.1f     // the blue/purple module's "R100" resistor; 0.01f if you fit R010
#define CURRENT_LIMIT_A    3.0f     // hard limit: above this for CURRENT_LIMIT_MS -> cut at once ("overload")
                                    // (0.1 ohm module measures up to 3.2 A; raise with a 0.01 ohm shunt)
#define CURRENT_LIMIT_MS   300
// Resistance detection: the motor's normal current at each speed is learned in the first seconds
// at that speed. If the current rises above max(normal x RESIST_FACTOR, normal + RESIST_MARGIN_A):
//   for RESIST_SOFT_MS -> one level slower (an event is logged for the therapist);
//   for RESIST_STOP_MS -> stop (fault "overload"; a deliberate speed request clears it).
// Can be switched off in the app.
#define RESIST_FACTOR      1.6f
#define RESIST_MARGIN_A    0.30f
#define RESIST_SOFT_MS     400
#define RESIST_STOP_MS     2000
#define RESIST_LEARN_MS    1000     // ignore the first second at a new speed (settling)
#define RESIST_LEARN_N     20       // samples (every 100 ms) to learn a speed's normal current

// ---------------------------------------------------------------- Battery (optional)
// Not needed with the INA219, which measures the battery voltage itself.
// Fit a divider: battery + -- 100k --+-- 27k -- battery - (ESP32 GND), the middle to PIN_BATTERY.
// 12.6 V (full 3S) gives 2.68 V at the pin, inside the ESP32's 3.3 V.
#ifndef USE_BATTERY
#define USE_BATTERY    0
#endif
#define PIN_BATTERY    34           // ADC1 pin (ADC2 pins do not work while Wi-Fi is on)
#define BATTERY_DIVIDER ((100.0f + 27.0f) / 27.0f)
#define BATTERY_CAL    1.00f        // multiply to match a multimeter (e.g. 1.03 if the app reads 3 % low)
#define BATTERY_CELLS  3            // 3 = 3S LiPo (11.1 V)
#define BATTERY_WARN_V_PER_CELL    3.50f   // "Battery low" on the LCD and in the app
#define BATTERY_CUTOFF_V_PER_CELL  3.30f   // the motor stops (fault "battery_low") to protect the LiPo
#define BATTERY_CUTOFF_MS          3000    // must stay below the cut-off this long (load sag is brief)

// Speed compensation: keep each level's speed the same from a full to a low battery.
// The ESC passes a share of the battery voltage, so a full pack runs faster. The pulse above the
// ESC's dead zone is scaled by BATTERY_REF_V / battery voltage (limited to x0.6 .. x1.6).
#define BATTERY_COMPENSATE 1
#define BATTERY_REF_V      11.1f    // battery voltage at which LEVEL_PULSE_US give the speeds you want
#define ESC_DEADBAND_US    65       // pulse above stop where the motor just starts turning (calibrate); also
                                    // where every ramp from stop begins, so the speed-up is gradual


// ---------------------------------------------------------------- On-machine panel: 16x2 LCD + 4x4 keypad
// Both are optional: with nothing connected the firmware simply finds no LCD and no key presses.
#ifndef USE_LCD
#define USE_LCD      1              // 16x2 LCD with an I2C backpack (PCF8574) on PIN_I2C_SDA / PIN_I2C_SCL
#endif
#define LCD_I2C_ADDR 0              // 0 = find it automatically (usually 0x27 or 0x3F)

#ifndef USE_KEYPAD
#define USE_KEYPAD   1              // 4x4 membrane keypad (8-pin ribbon)
#endif
// Ribbon pins 1-4 are the rows (1 2 3 A / 4 5 6 B / 7 8 9 C / * 0 # D), pins 5-8 the columns.
// Pin 1 is the leftmost with the keys facing you. If keys come out wrong, swap the two arrays.
static const uint8_t KEYPAD_ROW_PINS[4] = {13, 16, 17, 19};
static const uint8_t KEYPAD_COL_PINS[4] = {23, 25, 26, 33};   // must support INPUT_PULLUP (not 34-39)
#define TIMER_MAX_MIN  60           // longest session the keypad timer accepts
