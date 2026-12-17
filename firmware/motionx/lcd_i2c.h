// =====================================================================================
//  Minimal 16x2 character LCD driver (HD44780) over the common PCF8574 I2C backpack.
//  Backpack wiring (the usual blue/black board): P0=RS P1=RW P2=E P3=backlight P4..P7=D4..D7.
//  No library needed. Wire.begin() must be called before begin().
// =====================================================================================
#pragma once
#include <Arduino.h>
#include <Wire.h>

class LcdI2C {
 public:
  /** Find and initialise the LCD. addr 0 = search the PCF8574 / PCF8574A address ranges. */
  bool begin(uint8_t addr) {
    if (addr == 0) addr = find();
    if (addr == 0 || !present(addr)) return false;
    addr_ = addr;
    delay(50);  // LCD power-up
    // 4-bit initialisation (HD44780 datasheet, "initializing by instruction").
    pulse(0x30);
    delayMicroseconds(4500);
    pulse(0x30);
    delayMicroseconds(4500);
    pulse(0x30);
    delayMicroseconds(150);
    pulse(0x20);         // switch to 4-bit
    command(0x28);       // 2 lines, 5x8 font
    command(0x0C);       // display on, cursor off, blink off
    command(0x01);       // clear
    delay(2);
    command(0x06);       // entry mode: left to right
    ok_ = true;
    return true;
  }

  bool ok() const { return ok_; }
  uint8_t address() const { return addr_; }

  /** Write one full row (0 or 1); shorter text is padded with spaces to 16 characters. */
  void setLine(uint8_t row, const char *text) {
    if (!ok_) return;
    command(0x80 | (row ? 0x40 : 0x00));
    for (uint8_t i = 0; i < 16; i++) {
      char c = *text ? *text++ : ' ';
      send((uint8_t)c, RS);
    }
  }

 private:
  static const uint8_t RS = 0x01, EN = 0x04, BL = 0x08;
  uint8_t addr_ = 0;
  bool ok_ = false;

  static bool present(uint8_t a) {
    Wire.beginTransmission(a);
    return Wire.endTransmission() == 0;
  }

  static uint8_t find() {
    // PCF8574 (0x20-0x27) and PCF8574A (0x38-0x3F), most common first.
    // 0x3C/0x3D are skipped: that is where SSD1306 OLED displays live.
    static const uint8_t candidates[] = {0x27, 0x3F, 0x26, 0x25, 0x24, 0x23, 0x22, 0x21, 0x20,
                                         0x3E, 0x3B, 0x3A, 0x39, 0x38};
    for (uint8_t a : candidates)
      if (present(a)) return a;
    return 0;
  }

  /** Clock one high nibble into the LCD (used only during initialisation). */
  void pulse(uint8_t highNibble) {
    expander(highNibble | BL | EN);
    expander(highNibble | BL);
  }

  void expander(uint8_t v) {
    Wire.beginTransmission(addr_);
    Wire.write(v);
    Wire.endTransmission();
  }

  /** Send a full byte (command when mode = 0, character when mode = RS) in one I2C transaction. */
  void send(uint8_t value, uint8_t mode) {
    const uint8_t hi = (value & 0xF0) | mode | BL;
    const uint8_t lo = ((value << 4) & 0xF0) | mode | BL;
    Wire.beginTransmission(addr_);
    Wire.write(hi | EN);
    Wire.write(hi);
    Wire.write(lo | EN);
    Wire.write(lo);
    Wire.endTransmission();
    delayMicroseconds(40);  // command execution time
  }

  void command(uint8_t v) { send(v, 0); }
};
