// Build the files a machine is updated with over Wi-Fi, into public/machine/ (served by the website):
//
//   motionx-firmware.bin   the compiled firmware (ESP32, default 4 MB partition table)
//   motionx-app.bin        the web app as a LittleFS image (firmware/motionx/data, 0x160000 bytes)
//   latest.json            versions, sizes and SHA-256 of both
//
//   npm run build:machine
//
// Needs arduino-cli with the ESP32 core 3.3.13 and the four libraries (see docs/firmware.md).
// ARDUINO_CLI / ARDUINO_CONFIG / MKLITTLEFS override where they are found.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sketch = join(root, 'firmware', 'motionx');
const outDir = join(root, 'public', 'machine');
const buildDir = join(root, 'firmware', 'build');
const FS_SIZE = 0x160000; // default.csv: the "spiffs" partition used by LittleFS
const APP_SLOT = 0x140000; // default.csv: each of the two OTA app slots

const cli = process.env.ARDUINO_CLI || 'arduino-cli';
const cfg = process.env.ARDUINO_CONFIG ? ['--config-file', process.env.ARDUINO_CONFIG] : [];
const run = (cmd, args) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'] }).toString();

const ino = readFileSync(join(sketch, 'motionx.ino'), 'utf8');
const fw = /FW_VERSION = "([^"]+)"/.exec(ino)?.[1];
if (!fw) throw new Error('FW_VERSION not found in motionx.ino');

console.log('1/3 Building the app for the machine...');
execFileSync('node', [join(root, 'scripts', 'build-device.mjs')], { stdio: 'inherit' });

console.log(`2/3 Compiling firmware ${fw}...`);
run(cli, [...cfg, 'compile', '--fqbn', 'esp32:esp32:esp32', '--build-path', buildDir, '--warnings', 'default', sketch]);
const fwBin = join(buildDir, 'motionx.ino.bin');
const fwBytes = statSync(fwBin).size;
if (fwBytes > APP_SLOT) throw new Error(`Firmware is ${fwBytes} bytes, more than the ${APP_SLOT}-byte OTA slot`);
if (readFileSync(fwBin)[0] !== 0xe9) throw new Error('Firmware image does not start with the ESP32 magic byte');

console.log('3/3 Packing the app into a LittleFS image...');
const findTool = (dir, name) => {
  if (!existsSync(dir)) return null;
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) {
      const hit = findTool(p, name);
      if (hit) return hit;
    } else if (n === name || n === `${name}.exe`) return p;
  }
  return null;
};
let mk = process.env.MKLITTLEFS;
if (!mk) {
  const data = JSON.parse(run(cli, [...cfg, 'config', 'dump', '--json'])).config?.directories?.data;
  mk = data && findTool(join(data, 'packages', 'esp32', 'tools', 'mklittlefs'), 'mklittlefs');
}
if (!mk) throw new Error('mklittlefs not found: set MKLITTLEFS');
mkdirSync(outDir, { recursive: true });
const appBin = join(outDir, 'motionx-app.bin');
run(mk, ['-c', join(sketch, 'data'), '-p', '256', '-b', '4096', '-s', String(FS_SIZE), appBin]);
const app = readFileSync(appBin);
if (app.length !== FS_SIZE || app.subarray(8, 16).toString() !== 'littlefs') throw new Error('Unexpected LittleFS image');

copyFileSync(fwBin, join(outDir, 'motionx-firmware.bin'));
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const info = {
  fw,
  firmwareBytes: fwBytes,
  firmwareSha256: sha(readFileSync(fwBin)),
  appBytes: app.length,
  appSha256: sha(app),
  built: new Date().toISOString().slice(0, 10),
};
writeFileSync(join(outDir, 'latest.json'), `${JSON.stringify(info, null, 2)}\n`);
console.log(`\npublic/machine: firmware ${fw} (${(fwBytes / 1024).toFixed(0)} KB, ${((fwBytes / APP_SLOT) * 100).toFixed(0)}% of the slot), app image ${(app.length / 1024).toFixed(0)} KB`);
