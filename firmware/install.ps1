# MOTION-X one-step installer for Windows: downloads the latest firmware and web app from GitHub,
# installs the tools, and flashes the ESP32. Nothing to unzip or copy by hand.
#
# In PowerShell (Arduino IDE closed, ESP32 plugged in, motor disconnected or ESC battery unplugged):
#   irm https://raw.githubusercontent.com/VismayVChandra/Motion-X0/main/firmware/install.ps1 | iex
#
# Not a medical device. Prototype. Use under supervision.

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Repo = 'VismayVChandra/Motion-X0'
if (-not $Branch) { $Branch = 'main' }   # set $Branch before running to flash another branch

function Step($msg) { Write-Host "`n=== $msg ===" -ForegroundColor Cyan }

# ---------------------------------------------------------------- 1. Find the ESP32's COM port
Step 'Finding the ESP32 (COM port)'
if (-not $Port) {
  $ports = @(Get-CimInstance Win32_PnPEntity -ErrorAction SilentlyContinue |
      Where-Object { $_.Name -match '\((COM\d+)\)' } |
      ForEach-Object { [pscustomobject]@{ Port = ([regex]::Match($_.Name, 'COM\d+')).Value; Name = $_.Name } })
  $usb = @($ports | Where-Object { $_.Name -match 'CP210|CH340|CH910|USB-SERIAL|USB Serial|UART|FTDI' })
  if ($usb.Count -eq 1) { $Port = $usb[0].Port }
  elseif ($ports.Count -eq 1) { $Port = $ports[0].Port }
  else {
    if ($ports.Count -eq 0) { Write-Host 'No COM port found. Is the ESP32 plugged in with a data USB cable?' -ForegroundColor Yellow }
    else { $ports | ForEach-Object { Write-Host "  $($_.Port)  $($_.Name)" } }
    $Port = Read-Host 'Type the ESP32 port (for example COM5)'
  }
}
Write-Host "Using $Port"

# ---------------------------------------------------------------- 2. Download and extract
Step "Downloading MOTION-X ($Branch) from GitHub"
$work = Join-Path $env:USERPROFILE 'motionx-flash-latest'
if (Test-Path $work) { Remove-Item $work -Recurse -Force }
New-Item -ItemType Directory -Force $work | Out-Null
$zip = Join-Path $work 'motionx.zip'
Invoke-WebRequest "https://github.com/$Repo/archive/refs/heads/$Branch.zip" -OutFile $zip -UseBasicParsing
Unblock-File $zip   # no "downloaded from the internet" mark on the extracted scripts
Expand-Archive $zip $work -Force
$top = Get-ChildItem $work -Directory | Select-Object -First 1
$fw = Join-Path $top.FullName 'firmware'
if (-not (Test-Path (Join-Path $fw 'motionx\data\index.html.gz'))) { throw "The download has no built web app (firmware\motionx\data). Tell the team to run npm run build:device and push." }
Write-Host "Extracted to $($top.FullName)"

# ---------------------------------------------------------------- 3. Flash (tools are installed on first run)
$env:Path += ";$env:USERPROFILE\arduino-cli"
Get-ChildItem "$env:USERPROFILE\arduino-cli" -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue
& powershell -ExecutionPolicy Bypass -File (Join-Path $fw 'flash-windows.ps1') -Port $Port
if ($LASTEXITCODE -ne 0) { throw 'Flashing failed: see the messages above.' }
