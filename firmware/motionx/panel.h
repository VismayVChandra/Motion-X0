// =====================================================================================
//  On-machine panel: 4x4 keypad + 16x2 LCD. Lets the machine be used without a phone.
//
//  Keys (the IR remote keeps working alongside: 0 = stop, 1/2/3 = speed):
//    1 2 3   speed level (starts the motor, or changes speed while running)
//    0 / D   STOP (D always works, also while typing minutes)
//    A       timer: type minutes (1-60), # to start at the chosen level, * to clear / go back
//    B       show Wi-Fi name, password and address on the LCD
//    C       show status (firmware, phone connected, pedal speed)
//    *       back
//  The emergency stop latch can only be reset from the app, as with the remote.
//
//  Included by motionx.ino after the motor code; uses: motor, applyCommand(), motorRunning(),
//  reachedLevel(), rpmAvailable, rpmValue, appClientCount(), FW_VERSION.
// =====================================================================================
#pragma once

namespace panel {

enum Mode : uint8_t { MODE_NORMAL, MODE_ENTRY, MODE_WIFI, MODE_INFO };

static Mode mode = MODE_NORMAL;
static uint32_t modeUntilMs = 0;      // MODE_WIFI / MODE_INFO return to normal at this time
static uint32_t modeStartMs = 0;
static uint8_t chosenLevel = 1;       // level the timer starts at (last 1/2/3 pressed)
static uint8_t entryMin = 0;          // minutes being typed
static uint8_t entryDigits = 0;
static bool timerActive = false;
static uint32_t timerEndMs = 0;
static char msg1[17] = "", msg2[17] = "";
static uint32_t msgUntilMs = 0;       // a short message overrides the normal screen until then

static const char *levelName(uint8_t l) {
  switch (l) {
    case 1: return "Gentle";
    case 2: return "Steady";
    case 3: return "Brisk";
    default: return "";
  }
}

static void showMessage(const char *a, const char *b, uint32_t ms) {
  snprintf(msg1, sizeof msg1, "%s", a);
  snprintf(msg2, sizeof msg2, "%s", b);
  msgUntilMs = millis() + ms;
}

static bool canStart() { return motor.fault != FAULT_ESTOP && motor.fault != FAULT_NOT_ARMED; }

static void stopAll() {
  Cmd c{CMD_STOP, 0, 0};
  applyCommand(c, SRC_KEYPAD);
  timerActive = false;
}

static void setLevel(uint8_t level) {
  Cmd c{CMD_SET_SPEED, level, 0};
  applyCommand(c, SRC_KEYPAD);
}

/** Handle one key press. */
static void onKey(char k, uint32_t now) {
  Serial.printf("[keypad] %c\n", k);
  msgUntilMs = 0;  // any key dismisses a message

  if (k == 'D') {  // STOP always wins
    stopAll();
    mode = MODE_NORMAL;
    return;
  }

  if (mode == MODE_ENTRY) {
    if (k >= '0' && k <= '9') {
      if (entryDigits < 2) {
        entryMin = entryMin * 10 + (k - '0');
        entryDigits++;
      }
    } else if (k == '*') {
      if (entryDigits > 0) {
        entryMin = 0;
        entryDigits = 0;
      } else {
        mode = MODE_NORMAL;
      }
    } else if (k == '#') {
      if (entryMin < 1 || entryMin > motor.maxMin) {
        char top[17];
        snprintf(top, sizeof top, "Enter 1 to %u", motor.maxMin);  // the plan's limit on the machine
        showMessage(top, "minutes, then #", 2500);
        entryMin = 0;
        entryDigits = 0;
      } else if (!canStart()) {
        mode = MODE_NORMAL;  // the screen explains why (e-stop / starting up)
      } else {
        setLevel(chosenLevel);
        timerActive = true;
        timerEndMs = now + (uint32_t)entryMin * 60000UL;
        mode = MODE_NORMAL;
      }
    }
    return;
  }

  // Normal (or an info screen, which any key leaves)
  const bool wasInfo = mode == MODE_WIFI || mode == MODE_INFO;
  mode = MODE_NORMAL;
  switch (k) {
    case '0':
      stopAll();
      break;
    case '1':
    case '2':
    case '3': {
      const uint8_t want = k - '0';
      chosenLevel = want > motor.maxLevel ? motor.maxLevel : want;
      setLevel(chosenLevel);
      if (want > motor.maxLevel) {
        char top[17];
        snprintf(top, sizeof top, "Max level %u", motor.maxLevel);
        showMessage(top, "Set by therapist", 2500);
      }
      break;
    }
    case 'A':
      mode = MODE_ENTRY;
      entryMin = 0;
      entryDigits = 0;
      break;
    case 'B':
      if (!wasInfo) {
        mode = MODE_WIFI;
        modeStartMs = now;
        modeUntilMs = now + 18000;  // 3 pages of 4 s, shown 1.5 times
      }
      break;
    case 'C':
      if (!wasInfo) {
        mode = MODE_INFO;
        modeStartMs = now;
        modeUntilMs = now + 8000;
      }
      break;
    case '*':
      break;  // back
    default:
      if (k >= '4' && k <= '9') showMessage("Speeds: 1 2 3", "Timer: press A", 2000);
      break;
  }
}

/** Timer bookkeeping; call every loop. */
static void tick(uint32_t now) {
  if ((mode == MODE_WIFI || mode == MODE_INFO) && (int32_t)(now - modeUntilMs) >= 0) mode = MODE_NORMAL;
  if (!timerActive) return;
  // Someone else stopped it, a fault stopped it, or the app took control: the timer ends.
  if (motor.target == 0 || motor.fault != FAULT_NONE || motor.source == SRC_APP) {
    timerActive = false;
    return;
  }
  if ((int32_t)(now - timerEndMs) >= 0) {
    stopAll();
    showMessage("Session done!", "Well done", 8000);
    Serial.println(F("[panel] timer finished -> stop"));
  }
}

/** Build the two LCD lines for the current state. */
static void render(uint32_t now, char *l1, char *l2) {
  const size_t n = 17;
  if (motor.fault == FAULT_ESTOP) {
    snprintf(l1, n, "EMERGENCY STOP");
    snprintf(l2, n, "Reset in app");
    return;
  }
  if (motor.fault == FAULT_NOT_ARMED) {
    snprintf(l1, n, "MOTION-X");
    snprintf(l2, n, "Starting up...");
    return;
  }
  if (motor.fault == FAULT_BATTERY) {
    snprintf(l1, n, "Battery low:");
    snprintf(l2, n, "Charge battery");
    return;
  }
  if (motor.fault == FAULT_OVERLOAD) {
    snprintf(l1, n, "Resistance felt");
    snprintf(l2, n, "Check, then 1-3");
    return;
  }
  if (motor.fault == FAULT_STALL) {
    snprintf(l1, n, "Motor blocked!");
    snprintf(l2, n, "Check, then 1-3");
    return;
  }
  if (calRun.active) {
    snprintf(l1, n, "Calibrating");
    snprintf(l2, n, "%u us   D Stop", (unsigned)(calRun.out + 0.5f));
    return;
  }
  if (msgUntilMs && (int32_t)(now - msgUntilMs) < 0) {
    snprintf(l1, n, "%s", msg1);
    snprintf(l2, n, "%s", msg2);
    return;
  }
  if (mode == MODE_ENTRY) {
    snprintf(l1, n, "Timer: Level %u", chosenLevel);
    if (entryDigits == 0) snprintf(l2, n, "Min: __    # Go");
    else snprintf(l2, n, "Min: %-2u    # Go", entryMin);
    return;
  }
  if (mode == MODE_WIFI) {
    char other[33], ip[16];
    const bool joined = homeWifiInfo(other, sizeof other, ip, sizeof ip);
    const uint32_t page = ((now - modeStartMs) / 4000) % (joined ? 3 : 2);  // 4 s each
    if (page == 0) {
      snprintf(l1, n, "WiFi: %s", AP_SSID);
      snprintf(l2, n, "Pass: %s", AP_PASSWORD);
    } else if (page == 1) {
      snprintf(l1, n, "Open in browser");
      snprintf(l2, n, "192.168.4.1");
    } else {
      snprintf(l1, n, "On %s", other);  // the home Wi-Fi / phone hotspot it joined
      snprintf(l2, n, "%s", ip);
    }
    return;
  }
  if (mode == MODE_INFO) {
    snprintf(l1, n, "FW %s App %s", FW_VERSION, appClientCount() ? "On" : "Off");
    if (currentAvailable && batteryAvailable) snprintf(l2, n, "%.1fV %u%% %.2fA", batteryV, batteryPercent(batteryV), currentValue);
    else if (batteryAvailable) snprintf(l2, n, "Batt %.1fV %u%%", batteryV, batteryPercent(batteryV));
    else if (rpmAvailable) snprintf(l2, n, "Speed: %.0f rpm", rpmValue);
    else snprintf(l2, n, "No speed sensor");
    return;
  }
  if (motor.fault == FAULT_HEARTBEAT) {
    snprintf(l1, n, "Phone link lost");
    snprintf(l2, n, "Stopped  1-3 Go");
    return;
  }
  if (motor.target == 0 && motorRunning()) {
    snprintf(l1, n, "Stopping...");
    snprintf(l2, n, "Please wait");
    return;
  }
  if ((motorRunning() || motor.target > 0) && motor.targetDir != motor.dir) {
    snprintf(l1, n, "Reversing...");
    snprintf(l2, n, "Stop, then %s", motor.targetDir > 0 ? "fwd" : "back");
    return;
  }
  if (motorRunning() || motor.target > 0) {
    const uint8_t now_l = reachedLevel();
    if (now_l != motor.target) snprintf(l1, n, "Level %u -> %u", now_l, motor.target);
    else if (motor.dir < 0) snprintf(l1, n, "Level %u  Back", motor.target);
    else snprintf(l1, n, "Level %u  %s", motor.target, levelName(motor.target));
    if (timerActive) {
      const int32_t ms = (int32_t)(timerEndMs - now);
      const uint32_t left = ms > 0 ? ((uint32_t)ms + 999) / 1000 : 0;
      snprintf(l2, n, "Time left %02u:%02u", (unsigned)((left / 60) % 100), (unsigned)(left % 60));
    } else if (motor.source == SRC_APP) {
      snprintf(l2, n, "Via App  D Stop");
    } else {
      snprintf(l2, n, "Running  D Stop");
    }
    return;
  }
  snprintf(l1, n, "MOTION-X   Ready");
  if (batteryLow) snprintf(l2, n, "Battery low!");
  else snprintf(l2, n, "1-3 Go  A Timer");
}

// ---------------------------------------------------------------- Keypad hardware
#if USE_KEYPAD
static const char KEYMAP[4][4] = {
    {'1', '2', '3', 'A'}, {'4', '5', '6', 'B'}, {'7', '8', '9', 'C'}, {'*', '0', '#', 'D'}};

static void keypadBegin() {
  for (uint8_t r = 0; r < 4; r++) pinMode(KEYPAD_ROW_PINS[r], INPUT);  // rows float until scanned
  for (uint8_t c = 0; c < 4; c++) pinMode(KEYPAD_COL_PINS[c], INPUT_PULLUP);
}

/** The key held now, or 0. Only one row is driven at a time, so two held keys cannot short rows. */
static char keypadScan() {
  char found = 0;
  for (uint8_t r = 0; r < 4 && !found; r++) {
    pinMode(KEYPAD_ROW_PINS[r], OUTPUT);
    digitalWrite(KEYPAD_ROW_PINS[r], LOW);
    delayMicroseconds(10);
    for (uint8_t c = 0; c < 4; c++) {
      if (digitalRead(KEYPAD_COL_PINS[c]) == LOW) {
        found = KEYMAP[r][c];
        break;
      }
    }
    pinMode(KEYPAD_ROW_PINS[r], INPUT);
  }
  return found;
}

/** Debounced key presses; call often (scans every 10 ms). Returns true if a key was handled. */
static bool keypadPoll(uint32_t now) {
  static uint32_t lastScanMs = 0, changedAt = 0;
  static char raw = 0, stable = 0;
  if (now - lastScanMs < 10) return false;
  lastScanMs = now;
  const char k = keypadScan();
  if (k != raw) {
    raw = k;
    changedAt = now;
    return false;
  }
  if (k != stable && now - changedAt >= 30) {
    stable = k;
    if (k) {
      onKey(k, now);
      return true;
    }
  }
  return false;
}
#endif

// ---------------------------------------------------------------- LCD hardware
#if USE_LCD
static LcdI2C lcd;
static char shown1[17] = "\x01", shown2[17] = "\x01";  // force the first draw

static void lcdBegin() {
  if (lcd.begin(LCD_I2C_ADDR)) {
    Serial.printf("[lcd] found at 0x%02X\n", lcd.address());
    lcd.setLine(0, "MOTION-X");
    lcd.setLine(1, "Starting up...");
  } else {
    Serial.println(F("[lcd] not found (check SDA 21, SCL 22, 5V, GND)"));
  }
}

/** Redraw changed lines, at most every 200 ms (each line takes a few ms on I2C). */
static void lcdUpdate(uint32_t now) {
  static uint32_t lastMs = 0;
  if (!lcd.ok() || now - lastMs < 200) return;
  lastMs = now;
  char l1[17], l2[17];
  render(now, l1, l2);
  if (strcmp(l1, shown1)) {
    lcd.setLine(0, l1);
    strcpy(shown1, l1);
  }
  if (strcmp(l2, shown2)) {
    lcd.setLine(1, l2);
    strcpy(shown2, l2);
  }
}
#endif

}  // namespace panel
