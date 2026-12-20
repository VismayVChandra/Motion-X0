# MOTION-X device protocol (v1)

JSON text frames over a WebSocket at `ws://192.168.4.1/ws`. The ESP32 runs its own Wi-Fi access point and serves the web app from the same address, so the page and the socket share an origin (no mixed-content problem).

> Prototype. Not a medical device. Use under supervision.

## Principles

1. **The device is the safety authority.** Ramping, the heartbeat timeout and the e-stop latch live in firmware. The app only requests; it never assumes a command took effect until a `state` message says so.
2. **Stop always wins.** `stop` and `estop` are accepted in every state, from every source (app or IR remote).
3. **Boot stopped.** After power-on the motor is stopped, `level = 0`, `target_level = 0`.

## App → device

| Message | Meaning |
|---|---|
| `{"cmd":"set_speed","level":N}` | Request speed level `N` (integer 0–3). `0` is the same as `stop`. The device ramps toward it. Ignored (state is re-sent) while a fault is latched. Clamped to the stored `max_level`. |
| `{"cmd":"set_speed","level":N,"dir":"fwd"\|"rev"}` | Same, in a direction (bidirectional ESC). Without `dir` the current direction is kept. See *Reversing* below. |
| `{"cmd":"set_limits","max_level":L,"max_min":M}` | Store limits from the therapist's plan (`L` 1–3, `M` 1–60 minutes). They survive power-off and apply to **every** control: the app, the IR remote and the keypad (whose timer may not exceed `M`). A lower `max_level` applies at once. The app sends this on connect and whenever the plan changes. |
| `{"cmd":"stop"}` | Ramp down to stopped (fast ramp). |
| `{"cmd":"estop"}` | Emergency stop: cut motor output **immediately** (no ramp) and latch `fault = "estop"`. |
| `{"cmd":"reset"}` | Clear a latched fault. Only accepted when the motor is stopped. Does not restart the motor. |
| `{"cmd":"ping"}` | Heartbeat. The device answers with a `state` message. |
| `{"cmd":"cal_start"}` | Enter calibration mode (firmware 0.10). Only from the app, with the motor stopped and no fault. See *Calibration*. |
| `{"cmd":"cal_pulse","us":P}` | Calibration mode: drive the ESC with pulse `P` µs, clamped to the hard limits (1360–1640). |
| `{"cmd":"cal_save","fwd":[a,b,c],"rev":[d,e,f],"db":[s,r]}` | Store a calibration (levels 1–3 forward and backward, start offsets) if it passes the rules below, then ramp to stop and leave calibration mode. Invalid values are ignored. |
| `{"cmd":"cal_end"}` | Leave calibration mode without saving (ramps back to stop). |
| `{"cmd":"cal_reset"}` | Go back to the factory values in `config.h` (motor stopped, not calibrating). |
| `{"cmd":"set_sensors","speed":bool,"resist":bool}` | Switch the speed sensor and resistance detection on or off (firmware 0.12; stored on the machine). Either field may be left out. |

Level mapping matches the existing IR remote: `0` = stop, `1` / `2` / `3` = speed levels.

Unknown or malformed messages are ignored. They do **not** count as a heartbeat.

## Device → app

```json
{"type":"state","v":1,"level":1,"target_level":2,"running":true,"rpm":18.5,"current":null,"fault":null,"source":"app"}
```

| Field | Type | Meaning |
|---|---|---|
| `type` | `"state"` | Message type. |
| `v` | number | Protocol version (`1`). |
| `level` | 0–3 | Speed level the output has actually reached. |
| `target_level` | 0–3 | Level requested. Differs from `level` while ramping. |
| `running` | bool | `true` while motor output is above zero (including while ramping down). |
| `rpm` | number \| null | Crank rpm from the hall sensor; `null` when no sensor is fitted. |
| `current` | number \| null | Motor current in amps from the INA219; `null` when absent. |
| `fault` | string \| null | Latched fault code, or `null`. |
| `source` | `"app"` \| `"ir"` \| `"keypad"` \| `"none"` | Who issued the last motion command (`"keypad"`: the 4x4 keypad on the machine). |
| `dir` | `"fwd"` \| `"rev"` | Direction the motor turns (or last turned). Missing on older firmware: treat as `"fwd"`. |
| `target_dir` | `"fwd"` \| `"rev"` | Requested direction; differs from `dir` while stopping and pausing before reversing. |
| `max_level` | 1–3 | Speed limit stored on the machine (3 = no limit). Missing on older firmware: treat as 3. |
| `battery_v` | number \| null | Battery pack voltage; `null` without a battery monitor. |
| `battery_pct` | 0–100 \| null | Charge estimate (LiPo resting-voltage table). |
| `battery_low` | bool | Below the warning level (3.5 V per cell): charge soon. |
| `fw` | string | Firmware version (0.10 and later). |
| `reversible` | bool | The ESC can turn backward (`ESC_REVERSIBLE`). |
| `cal_active` | bool | Calibration mode. `running` is true while the calibration pulse is away from stop. |
| `cal_us` | number \| null | Pulse output in calibration mode (µs), else `null`. |
| `sensors` | object | `{"speed":bool,"current":bool,"resist":bool}` (0.12): speed sensor switched on, INA219 found, resistance detection on. |
| `pulses` | number | Speed-sensor pulses since start-up, counted even when the sensor is switched off (to test it). |
| `resist_n` | number | Resistance episodes since start-up (current limit or resistance). The app counts them per session. |
| `cal` | object | Calibration in use: `{"fwd":[1600,1615,1625],"rev":[1400,1385,1375],"db":[65,65],"custom":false}`. `custom` is false for the factory values. |

Sent about once per second, and immediately after any change (level reached, command accepted, fault set or cleared).

The app must accept messages that lack `v`, `target_level` or `source` (an older or simpler firmware): it treats missing `target_level` as equal to `level`, and missing `source` as `"none"`.

### Fault codes

| Code | Cause | Cleared by |
|---|---|---|
| `estop` | `estop` command received | `reset` |
| `heartbeat_timeout` | App was in control and sent nothing for 2 s | `reset`, or any new `set_speed` (from the app once it is back, or an IR remote speed key at the machine) |
| `esc_not_armed` | ESC arming sequence has not finished | Clears itself after arming |
| `battery_low` | Battery below the cut-off (3.3 V per cell) for 3 s: the motor stopped; speed commands refused | Clears itself once the pack is above 3.5 V per cell for 5 s with the motor stopped |
| `stalled` | Jam stop (speed sensor fitted): driven but the crank did not turn for 3 s; output cut at once | `reset`, or a deliberate `set_speed` (app, IR remote or keypad) |
| `overload` | Current above 3 A for 0.3 s (output cut at once), or the leg kept resisting for 2 s (ramped stop). Needs the INA219 | `reset`, or a deliberate `set_speed` (app, IR remote or keypad) |

## Heartbeat

- While a session runs (the app is in control), the app sends `{"cmd":"ping"}` every **500 ms**. Any valid command also counts as a heartbeat.
- If the app is in control (`source = "app"`, motor running) and the device hears **no valid message for 2 s**, it stops the motor (fast ramp to 0) and sets `fault = "heartbeat_timeout"`.
- If the app sees no `state` message for 2 s, it shows **"Connection lost, motor stopped"**. It knows the device will have stopped by itself.
- The timeout does not apply when the IR remote or the keypad started the motor (`source = "ir"` or `"keypad"`). They are separate, local controls.

## IR remote and keypad vs app

The keypad on the machine follows the same rules as the IR remote below (`source = "keypad"`). Its timer is kept by the firmware: it stops the motor when time is up, and ends if anyone stops the motor or the app takes control.


- IR `0` (stop) always wins, whoever started the motor.
- An IR speed key takes control: `source` becomes `"ir"`.
- An app `set_speed` takes control back: `source` becomes `"app"`.
- An IR key does not clear an `estop` latch; only `reset` from the app or a power cycle does. An IR speed key does clear a `heartbeat_timeout` (the operator is at the machine).
- While `fault` is `esc_not_armed` (first ~3 s after power-on) speed commands are ignored; the app shows "getting ready" and disables Start.

## Reversing (firmware)

- The motor never changes direction while moving. On a request for the other direction it ramps down to stopped (fast ramp), stays stopped for **1 s**, then ramps up the other way.
- `target_dir` shows the requested direction while this happens; `dir` changes only once the motor is stopped and the pause is over.
- The IR remote and keypad keep the current direction.
- A one-way ESC (`ESC_REVERSIBLE 0` in `config.h`) ignores `rev`.
- The backward pulses have their own calibration (`LEVEL_PULSE_REV_US`) and a hard floor (`ESC_MIN_US_LIMIT`).

## Ramping (firmware)

- Speed-up: at most ¼ of full output per second (stopped → level 3 takes at least 4 s).
- Slow-down and `stop`: at most ⅓ of full output per second (level 3 → stop takes about 3 s).
- Ramps from stop begin at the edge of the ESC's dead zone (`ESC_DEADBAND_US`), where the motor starts turning, so the whole ramp is visible as a gradual change of speed.
- `estop` and heartbeat timeout: `estop` is immediate; timeout uses the fast slow-down ramp.

## Calibration (firmware 0.10)

The app's wizard (Settings → Machine setup → Calibrate speeds) finds where this motor starts turning
and sets the three speeds by feel. The safety stays in the firmware:

- Calibration starts only from a standstill with no fault, and only from the app.
- The pulse changes at most 60 µs per second, never beyond the hard limits, and goes through stop
  with a 1 s pause before changing direction.
- Any stop (app, IR `0`, keypad `0`/`D`), an e-stop, a fault or 2 s without a heartbeat leaves
  calibration at once (stop pulse). Speed keys do nothing while calibrating. The LCD shows
  `Calibrating / 1580 us  D Stop`.
- Rules for saving (the app checks them too): forward `1500 < 1500+s <= Gentle < Steady < Brisk <= 1640`,
  backward the mirror image down to 1360, start offsets 5–150 µs. Stored in NVS; a damaged stored
  value falls back to `config.h`.

## Updates over Wi-Fi (firmware 0.10)

| Request | Meaning |
|---|---|
| `GET /update` | Update page built into the firmware: works even when the app files are missing. Opened automatically when they are. |
| `GET /api/info` | `{"fw":"0.10.0","app":true}`: firmware version and whether the app files are present. |
| `POST /api/update?target=app` | Multipart upload of `motionx-app.bin` (a LittleFS image). Replaces the app files; no restart. |
| `POST /api/update?target=firmware` | Multipart upload of `motionx-firmware.bin`. Written to the spare OTA slot; the machine restarts into it. A failed upload leaves the old firmware running. |

Answers: `200 {"ok":true,"restart":bool}`, `409 {"ok":false,"error":"motor_running"|"busy"}`,
`400 {"ok":false,"error":"not_firmware"|"not_app_image"|...}`. The first bytes are checked before
anything is written (firmware: `0xE9`; app image: `littlefs` at offset 8). While an upload runs,
speed and calibration commands are refused and the motor is held stopped. An upload silent for 20 s
is cancelled.

The website publishes the files at `/machine/motionx-firmware.bin`, `/machine/motionx-app.bin`
and `/machine/latest.json` (built with `npm run build:machine`).

## Home Wi-Fi / phone hotspot (firmware 0.11)

On the MOTION-X access point a phone has no internet: the firmware answers the phones' "is there
internet?" checks with yes on purpose, because otherwise Android sends everything, 192.168.4.1
included, over mobile data and the machine becomes unreachable. To keep the phone online, the
machine can also join another network (the phone's own hotspot, or a home router). The access
point always stays on.

| Request | Meaning |
|---|---|
| `GET /api/wifi` | `{"saved":"Vismay phone"\|null,"status":"off"\|"connecting"\|"waiting"\|"connected","ip":"10.71.153.37"\|null,"rssi":-50,"host":"motionx.local","ap_ip":"192.168.4.1"}` |
| `GET /api/wifi/scan` | `{"scanning":true}` until done, then `{"scanning":false,"networks":[{"ssid":"..","rssi":-50,"open":false}]}`. 409 while the motor runs. |
| `POST /api/wifi` | Form fields `ssid` (1–32) and `pass` (empty or 8–63). Saved in NVS; the machine joins. 409 while the motor runs. |
| `POST /api/wifi/retry` | Try to join now. |
| `POST /api/wifi/forget` | Remove the saved network. |

Joining moves the radio to that network's channel, which briefly drops phones on MOTION-X. So the
firmware only tries while the motor is stopped, turns the radio's own reconnecting off, gives up
an attempt after 15 s, and retries automatically (20 s, doubling to 5 min) only when no phone is
on the MOTION-X access point. The machine's hostname is `motionx`; `http://motionx.local` works
where the phone supports mDNS. The LCD's `B` pages show the joined network and the address. The
app served by the machine talks to the machine it was opened from, whichever address that is.

## Nominal rpm per level

Used for the simulator and as the cycle-count fallback when `rpm` is `null`. Calibrate on the real machine.

| Level | Nominal crank rpm |
|---|---|
| 0 | 0 |
| 1 | 15 |
| 2 | 25 |
| 3 | 35 |
