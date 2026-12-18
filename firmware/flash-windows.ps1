# MOTION-X: install everything and flash the ESP32 (firmware + web app) on Windows.
#
#   1. Close the Arduino IDE (it holds the COM port).
#   2. Motor unplugged from the ESC, or ESC battery disconnected.
#   3. In this folder (the one that contains "motionx"), run:
#        powershell -ExecutionPolicy Bypass -File flash-windows.ps1 -Port COM5
#      (find your port in Device Manager > Ports (COM & LPT))
#
# Everything is installed under C:\motionx-build: the ESP32 compiler fails to load when its
# path contains spaces (for example a Windows user name like "Firstname M Lastname").
#
# Not a medical device. Prototype. Use under supervision.

param(
  [Parameter(Mandatory = $true)][string]$Port,
  [string]$Root = 'C:\motionx-build',
  [string]$CoreVersion = '3.3.13'   # firmware is written for the 3.x ESP32 core
)
$ErrorActionPreference = 'Stop'

function Step($msg) { Write-Host "`n=== $msg ===" -ForegroundColor Cyan }
function Run($exe, [string[]]$argv) {
  & $exe @argv
  if ($LASTEXITCODE -ne 0) { throw "Failed: $exe $($argv -join ' ')" }
}

if ($Root -match '\s') { throw "-Root must not contain spaces: $Root" }
$src = Join-Path $PSScriptRoot 'motionx'
if (-not (Test-Path (Join-Path $src 'motionx.ino'))) { throw "motionx\motionx.ino not found next to this script." }
if (-not (Test-Path (Join-Path $src 'data\index.html.gz'))) { throw "motionx\data\ is missing: build the web app (npm run build:device) or use the ready-made zip." }

Step "Preparing $Root (no spaces in any path)"
foreach ($d in 'data', 'downloads', 'user', 'build', 'tmp', 'sketch') { New-Item -ItemType Directory -Force (Join-Path $Root $d) | Out-Null }
$env:TMP = Join-Path $Root 'tmp'
$env:TEMP = $env:TMP
$sketch = Join-Path $Root 'sketch\motionx'
if (Test-Path $sketch) { Remove-Item $sketch -Recurse -Force }
Copy-Item $src $sketch -Recurse

Step 'Finding arduino-cli'
$cli = $null
$candidates = @(
  (Get-Command arduino-cli -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source),
  "$env:USERPROFILE\arduino-cli\arduino-cli.exe",
  "$env:ProgramFiles\Arduino IDE\resources\app\lib\backend\resources\arduino-cli.exe",
  "$env:LOCALAPPDATA\Programs\Arduino IDE\resources\app\lib\backend\resources\arduino-cli.exe"
)
foreach ($c in $candidates) { if ($c -and (Test-Path $c)) { $cli = $c; break } }
if (-not $cli) {
  Write-Host 'Not found, downloading arduino-cli...'
  $dir = Join-Path $Root 'cli'
  New-Item -ItemType Directory -Force $dir | Out-Null
  Invoke-WebRequest 'https://downloads.arduino.cc/arduino-cli/arduino-cli_latest_Windows_64bit.zip' -OutFile "$dir\cli.zip"
  Unblock-File "$dir\cli.zip"
  Expand-Archive "$dir\cli.zip" $dir -Force
  $cli = "$dir\arduino-cli.exe"
}
Write-Host "Using $cli"
# Windows marks downloaded files ("Mark of the Web"); Smart App Control can then refuse to run them.
Unblock-File $cli -ErrorAction SilentlyContinue

# Own config file so nothing lives under the user profile path.
$cfg = Join-Path $Root 'arduino-cli.yaml'
Run $cli @('config', 'init', '--dest-file', $cfg, '--overwrite')
$C = @('--config-file', $cfg)
Run $cli ($C + @('config', 'set', 'directories.data', (Join-Path $Root 'data')))
Run $cli ($C + @('config', 'set', 'directories.downloads', (Join-Path $Root 'downloads')))
Run $cli ($C + @('config', 'set', 'directories.user', (Join-Path $Root 'user')))
Run $cli ($C + @('config', 'set', 'board_manager.additional_urls', 'https://espressif.github.io/arduino-esp32/package_esp32_index.json'))

Step "Installing the ESP32 board package $CoreVersion (first time: several minutes)"
Run $cli ($C + @('core', 'update-index'))
Run $cli ($C + @('core', 'install', "esp32:esp32@$CoreVersion"))

Step 'Installing libraries'
Run $cli ($C + @('lib', 'install', 'ESP Async WebServer', 'Async TCP', 'ArduinoJson', 'IRremote'))

Step "Compiling and uploading the firmware to $Port"
Run $cli ($C + @('compile', '--fqbn', 'esp32:esp32:esp32', '--build-path', (Join-Path $Root 'build'), '--upload', '-p', $Port, $sketch))

Step 'Uploading the web app (LittleFS)'
$tools = Join-Path $Root 'data\packages\esp32\tools'
$mk = Get-ChildItem $tools -Recurse -Filter 'mklittlefs.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
$esptool = Get-ChildItem $tools -Recurse -Filter 'esptool.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $mk) { throw "mklittlefs.exe not found under $tools" }
if (-not $esptool) { throw "esptool.exe not found under $tools" }
$img = Join-Path $Root 'littlefs.bin'
# Default 4MB partition table: filesystem at 0x290000, size 0x160000.
Run $mk.FullName @('-c', (Join-Path $sketch 'data'), '-p', '256', '-b', '4096', '-s', '0x160000', $img)
& $esptool.FullName --chip esp32 --port $Port --baud 921600 write_flash 0x290000 $img
if ($LASTEXITCODE -ne 0) {
  # Some boards do not drop into download mode on their own for a second upload in a row.
  Write-Host "`nThe ESP32 did not enter upload mode." -ForegroundColor Yellow
  Write-Host 'Press and HOLD the BOOT button on the ESP32, then press Enter here. Let go when "Writing at" appears.' -ForegroundColor Yellow
  Read-Host | Out-Null
  Run $esptool.FullName @('--chip', 'esp32', '--port', $Port, '--baud', '460800', 'write_flash', '0x290000', $img)
}

Step 'Done'
Write-Host 'Open the Arduino IDE Serial Monitor at 115200 baud and press EN/reset on the ESP32.'
Write-Host 'You should see "[esc] armed" and "[http] ready: open http://192.168.4.1".'
Write-Host 'Then press 0/1/2/3 on the remote and note the "[ir] IR command 0x.." codes for config.h.'
