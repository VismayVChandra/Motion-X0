# MOTION-X: install everything and flash the ESP32 (firmware + web app) on Windows.
#
#   1. Close the Arduino IDE (it holds the COM port).
#   2. Motor unplugged from the ESC, or ESC battery disconnected.
#   3. In this folder (the one that contains "motionx"), run:
#        powershell -ExecutionPolicy Bypass -File flash-windows.ps1 -Port COM5
#      (find your port in the Arduino IDE under Tools > Port, or Device Manager > Ports)
#
# Not a medical device. Prototype. Use under supervision.

param([Parameter(Mandatory = $true)][string]$Port)
$ErrorActionPreference = 'Stop'

function Step($msg) { Write-Host "`n=== $msg ===" -ForegroundColor Cyan }
function Run($exe, [string[]]$argv) {
  & $exe @argv
  if ($LASTEXITCODE -ne 0) { throw "Failed: $exe $($argv -join ' ')" }
}

$sketch = Join-Path $PSScriptRoot 'motionx'
$data = Join-Path $sketch 'data'
if (-not (Test-Path (Join-Path $sketch 'motionx.ino'))) { throw "motionx\motionx.ino not found next to this script." }
if (-not (Test-Path (Join-Path $data 'index.html.gz'))) { throw "motionx\data\ is missing: build the web app (npm run build:device) or use the ready-made zip." }

Step 'Finding arduino-cli (comes with the Arduino IDE 2)'
$cli = $null
$candidates = @(
  (Get-Command arduino-cli -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source),
  "$env:ProgramFiles\Arduino IDE\resources\app\lib\backend\resources\arduino-cli.exe",
  "$env:LOCALAPPDATA\Programs\Arduino IDE\resources\app\lib\backend\resources\arduino-cli.exe"
)
foreach ($c in $candidates) { if ($c -and (Test-Path $c)) { $cli = $c; break } }
if (-not $cli) {
  Write-Host 'Not in the usual places, searching (this can take a minute)...'
  $roots = @("$env:ProgramFiles", "${env:ProgramFiles(x86)}", "$env:LOCALAPPDATA\Programs", "$env:LOCALAPPDATA\Arduino15") | Where-Object { $_ -and (Test-Path $_) }
  $found = Get-ChildItem $roots -Recurse -Filter 'arduino-cli.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($found) { $cli = $found.FullName }
}
if (-not $cli) { throw 'arduino-cli not found. Is the Arduino IDE 2 installed?' }
Write-Host "Using $cli"

# Use the IDE's own settings so libraries land where the IDE sees them.
$cfgArgs = @()
$ideCfg = "$env:USERPROFILE\.arduinoIDE\arduino-cli.yaml"
if (Test-Path $ideCfg) { $cfgArgs = @('--config-file', $ideCfg) }

Step 'Installing the ESP32 board package (skips if already there)'
$url = 'https://espressif.github.io/arduino-esp32/package_esp32_index.json'
Run $cli ($cfgArgs + @('core', 'update-index', '--additional-urls', $url))
Run $cli ($cfgArgs + @('core', 'install', 'esp32:esp32', '--additional-urls', $url))

Step 'Installing libraries'
Run $cli ($cfgArgs + @('lib', 'install', 'ESP Async WebServer', 'Async TCP', 'ArduinoJson', 'IRremote'))

Step "Compiling and uploading the firmware to $Port"
Run $cli ($cfgArgs + @('compile', '--fqbn', 'esp32:esp32:esp32', '--upload', '-p', $Port, $sketch))

Step 'Uploading the web app (LittleFS)'
$tools = "$env:LOCALAPPDATA\Arduino15\packages\esp32\tools"
$mk = Get-ChildItem $tools -Recurse -Filter 'mklittlefs.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
$esptool = Get-ChildItem $tools -Recurse -Filter 'esptool.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $mk) { throw "mklittlefs.exe not found under $tools" }
if (-not $esptool) { throw "esptool.exe not found under $tools" }
$img = Join-Path $env:TEMP 'motionx-littlefs.bin'
# Default 4MB partition table: filesystem at 0x290000, size 0x160000.
Run $mk.FullName @('-c', $data, '-p', '256', '-b', '4096', '-s', '0x160000', $img)
Run $esptool.FullName @('--chip', 'esp32', '--port', $Port, '--baud', '921600', 'write_flash', '0x290000', $img)

Step 'Done'
Write-Host 'Open the Arduino IDE Serial Monitor at 115200 baud and press EN/reset on the ESP32.'
Write-Host 'You should see "[esc] armed" and "[http] ready: open http://192.168.4.1".'
Write-Host 'Then press 0/1/2/3 on the remote and note the "[ir] IR command 0x.." codes for config.h.'
