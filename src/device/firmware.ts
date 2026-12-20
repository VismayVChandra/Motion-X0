/**
 * Firmware this app was released with (must match FW_VERSION in firmware/motionx/motionx.ino; a
 * test checks). The machine-update screen offers an update when the machine reports an older one.
 */
export const LATEST_FIRMWARE = '0.11.0';

/** Files published with the website for updating a machine over its Wi-Fi (public/machine). */
export const MACHINE_FILES = {
  firmware: 'machine/motionx-firmware.bin',
  app: 'machine/motionx-app.bin',
  info: 'machine/latest.json',
} as const;

/** "0.9.1" < "0.10.0" (numeric, part by part). Unknown versions count as oldest. */
export function compareVersions(a: string | null, b: string | null): number {
  const parse = (v: string | null) => (v && /^\d+(\.\d+)*$/.test(v) ? v.split('.').map(Number) : null);
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) return pa ? 1 : pb ? -1 : 0;
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
}
