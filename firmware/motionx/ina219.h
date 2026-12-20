// =====================================================================================
//  Minimal INA219 driver (current + battery voltage), no library needed.
//  Reads the shunt voltage and the bus voltage registers directly; the current is the shunt
//  voltage divided by INA219_SHUNT_OHMS (config.h), so no calibration register is used.
//  Not a medical device. Prototype. Use under supervision.
// =====================================================================================
#pragma once
#include <Wire.h>

namespace ina219 {

static uint8_t addr = 0;  // 0 = not found

static bool writeReg(uint8_t reg, uint16_t v) {
  Wire.beginTransmission(addr);
  Wire.write(reg);
  Wire.write((uint8_t)(v >> 8));
  Wire.write((uint8_t)(v & 0xFF));
  return Wire.endTransmission() == 0;
}

static bool readReg(uint8_t reg, uint16_t &v) {
  Wire.beginTransmission(addr);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom((int)addr, 2) != 2) return false;
  v = ((uint16_t)Wire.read() << 8) | Wire.read();
  return true;
}

/**
 * Find the module (address 0x40, or 0x41 / 0x44 / 0x45 if its address pads are bridged) and
 * configure it: 32 V bus range, shunt range ±320 mV, 12-bit, 8-sample averaging, continuous.
 */
static bool begin() {
  static const uint8_t CANDIDATES[] = {0x40, 0x41, 0x44, 0x45};
  for (uint8_t a : CANDIDATES) {
    Wire.beginTransmission(a);
    if (Wire.endTransmission() != 0) continue;
    addr = a;
    // BRNG=1 (32 V), PG=/8 (±320 mV), BADC=SADC=1011 (12-bit, 8 samples), MODE=111 (continuous)
    if (writeReg(0x00, 0x3FDF)) return true;
  }
  addr = 0;
  return false;
}

static bool present() { return addr != 0; }

/** Current in amps (positive = from VIN+ to VIN-, battery to ESC). */
static bool readCurrent(float &amps) {
  uint16_t raw;
  if (!present() || !readReg(0x01, raw)) return false;
  const float shuntV = (int16_t)raw * 10e-6f;  // 10 µV per bit
  amps = shuntV / INA219_SHUNT_OHMS;
  return true;
}

/** Voltage at VIN- (the battery voltage on the ESC side of the shunt), in volts. */
static bool readBusVoltage(float &volts) {
  uint16_t raw;
  if (!present() || !readReg(0x02, raw)) return false;
  volts = (raw >> 3) * 0.004f;  // 4 mV per bit
  return true;
}

}  // namespace ina219
