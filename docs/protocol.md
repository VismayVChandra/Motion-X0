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

## Nominal rpm per level

Used for the simulator and as the cycle-count fallback when `rpm` is `null`. Calibrate on the real machine.

| Level | Nominal crank rpm |
|---|---|
| 0 | 0 |
| 1 | 15 |
| 2 | 25 |
| 3 | 35 |
