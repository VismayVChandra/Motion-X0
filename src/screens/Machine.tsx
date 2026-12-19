import { useEffect, useState } from 'preact/hooks';
import { compareVersions, LATEST_FIRMWARE, MACHINE_FILES } from '../device/firmware';
import { device } from '../device/instance';
import { ESC_STOP_US } from '../device/protocol';
import { deviceAppUrl, isServedByDevice } from '../device/url';
import { t } from '../i18n';
import { hrefFor } from '../router';
import { settingsStore } from '../store/settings';
import { Icon } from '../ui/Icon';
import { openTherapistView } from '../ui/PinGate';
import { levelName } from '../ui/session-bits';

/** Machine setup: speed calibration and updates over Wi-Fi. Therapist (PIN) only, when a PIN is set. */
export function Machine() {
  const s = settingsStore.settings.value;
  if (s.therapistPin && s.role !== 'therapist') {
    return (
      <section class="screen" aria-labelledby="machine-title">
        <h1 id="machine-title">{t('machine.title')}</h1>
        <div class="card-tonal">
          <Icon name="stethoscope" />
          <span>{t('machine.therapistOnly')}</span>
        </div>
        <button type="button" class="btn btn-primary btn-lg btn-block" onClick={openTherapistView}>
          {t('home.therapistView')}
        </button>
      </section>
    );
  }
  return (
    <section class="screen" aria-labelledby="machine-title">
      <a class="link" href={hrefFor('settings')}>
        <Icon name="chevronRight" size={18} class="flip" />
        {t('nav.settings')}
      </a>
      <div class="stack" style={{ gap: '6px' }}>
        <p class="eyebrow">{t('machine.eyebrow')}</p>
        <h1 id="machine-title">{t('machine.title')}</h1>
        <p class="muted">{t('machine.lead')}</p>
      </div>
      <SpeedsCard />
      <UpdateCard />
    </section>
  );
}

function SpeedsCard() {
  const st = device.state.value;
  const connected = device.link.value === 'connected';
  const c = st?.calib;
  const busy = !!st && (st.running || st.targetLevel > 0);
  return (
    <section class="card" aria-labelledby="speeds-title">
      <div class="row-between">
        <h2 id="speeds-title">{t('machine.speedsTitle')}</h2>
        {c && <span class={`badge ${c.custom ? 'ok' : 'neutral'}`}>{c.custom ? t('machine.calibrated') : t('machine.factory')}</span>}
      </div>
      {!connected ? (
        <p class="muted">{t('machine.connectFirst')}</p>
      ) : !c ? (
        <p class="muted">{t('machine.oldFirmware')}</p>
      ) : (
        <dl class="report-dl">
          <div>
            <dt>{t('therapist.dir_forward')}</dt>
            <dd>
              {c.fwd.map((us, i) => `${levelName(i + 1)} ${us}`).join(' · ')} µs
              <br />
              <span class="muted small">{t('machine.startsAt', { us: ESC_STOP_US + c.db[0] })}</span>
            </dd>
          </div>
          {st?.reversible && (
            <div>
              <dt>{t('therapist.dir_backward')}</dt>
              <dd>
                {c.rev.map((us, i) => `${levelName(i + 1)} ${us}`).join(' · ')} µs
                <br />
                <span class="muted small">{t('machine.startsAt', { us: ESC_STOP_US - c.db[1] })}</span>
              </dd>
            </div>
          )}
        </dl>
      )}
      <p class="muted small" style={{ margin: 0 }}>
        {t('machine.speedsWhy')}
      </p>
      <a
        class={`btn btn-primary btn-lg btn-block${!connected || !c ? ' disabled' : ''}`}
        href={hrefFor('calibrate')}
        aria-disabled={!connected || !c ? true : undefined}
        onClick={(e) => (!connected || !c) && e.preventDefault()}
      >
        <Icon name="wrench" />
        {t('machine.calibrate')}
      </a>
      {c?.custom && (
        <button
          type="button"
          class="btn btn-secondary btn-block"
          disabled={busy}
          onClick={() => window.confirm(t('machine.resetConfirm')) && device.send({ cmd: 'cal_reset' })}
        >
          <Icon name="rotateCcw" />
          {t('machine.reset')}
        </button>
      )}
    </section>
  );
}

interface LatestInfo {
  fw: string;
  firmwareBytes?: number;
  appBytes?: number;
  built?: string;
}

type UploadKind = 'app' | 'firmware';
type UploadState = { kind: UploadKind; pct: number } | { done: UploadKind } | { error: string } | null;

/** Check the first bytes so the wrong file is never sent (the machine checks again). */
export async function checkUpdateFile(file: File, kind: UploadKind): Promise<string | null> {
  if (file.size < 1024 || file.size > 2 * 1024 * 1024) return t('machine.wrongFile');
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  if (kind === 'firmware') return head[0] === 0xe9 ? null : t('machine.notFirmware');
  return String.fromCharCode(...head.slice(8, 16)) === 'littlefs' ? null : t('machine.notApp');
}

function upload(file: File, kind: UploadKind, onPct: (p: number) => void): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    const fd = new FormData();
    fd.append('file', file, file.name);
    const x = new XMLHttpRequest();
    x.open('POST', `/api/update?target=${kind}`);
    x.upload.onprogress = (e) => e.lengthComputable && onPct(Math.round((e.loaded * 100) / e.total));
    x.onload = () => {
      let body: { ok?: boolean; error?: string } = {};
      try {
        body = JSON.parse(x.responseText) as typeof body;
      } catch {
        /* not JSON */
      }
      resolve(x.status === 200 && body.ok ? { ok: true } : { ok: false, error: body.error ?? String(x.status) });
    };
    x.onerror = () => resolve({ ok: false, error: 'network' });
    x.send(fd);
  });
}

function UpdateCard() {
  const s = settingsStore.settings.value;
  const st = device.state.value;
  const onMachine = !s.demoMode && isServedByDevice(s.deviceUrl);
  const machineFw = st?.fw ?? null;
  const connected = device.link.value === 'connected';
  const behind = connected && compareVersions(machineFw, LATEST_FIRMWARE) < 0;

  return (
    <section class="card" aria-labelledby="update-title">
      <div class="row-between">
        <h2 id="update-title">{t('machine.updateTitle')}</h2>
        {connected && (
          <span class={`badge ${behind ? 'warn' : 'ok'}`}>{behind ? t('machine.updateAvailable', { v: LATEST_FIRMWARE }) : t('machine.upToDate')}</span>
        )}
      </div>
      <dl class="report-dl">
        <div>
          <dt>{t('machine.onMachine')}</dt>
          <dd>{connected ? (machineFw ? `${t('machine.firmware')} ${machineFw}` : t('machine.olderThan', { v: '0.10' })) : '–'}</dd>
        </div>
        <div>
          <dt>{t('machine.latest')}</dt>
          <dd>
            {t('machine.firmware')} {LATEST_FIRMWARE}
          </dd>
        </div>
      </dl>
      {onMachine ? <Uploader /> : <Downloads />}
    </section>
  );
}

/** On the website: get the files while there is internet. */
function Downloads() {
  const [info, setInfo] = useState<LatestInfo | null>(null);
  const s = settingsStore.settings.value;
  useEffect(() => {
    fetch(MACHINE_FILES.info, { cache: 'no-cache' })
      .then((r) => (r.ok ? (r.json() as Promise<LatestInfo>) : null))
      .then(setInfo)
      .catch(() => setInfo(null));
  }, []);
  const kb = (n?: number) => (n ? ` · ${Math.round(n / 1024)} KB` : '');
  const machineUrl = deviceAppUrl(s.deviceUrl) ?? 'http://192.168.4.1/';
  return (
    <>
      <ol class="steps-list">
        <li>
          <strong>{t('machine.dlStep1')}</strong>
          <div class="btn-pair" style={{ marginTop: '8px' }}>
            <a class="btn btn-secondary" href={MACHINE_FILES.app} download="motionx-app.bin">
              <Icon name="download" />
              {t('machine.appFile')}
              <span class="muted small">{kb(info?.appBytes)}</span>
            </a>
            <a class="btn btn-secondary" href={MACHINE_FILES.firmware} download="motionx-firmware.bin">
              <Icon name="download" />
              {t('machine.firmwareFile')}
              <span class="muted small">{kb(info?.firmwareBytes)}</span>
            </a>
          </div>
        </li>
        <li>
          <strong>{t('machine.dlStep2')}</strong> {t('machine.dlStep2Text', { url: machineUrl.replace(/\/$/, '') })}
        </li>
        <li>
          <strong>{t('machine.dlStep3')}</strong> {t('machine.dlStep3Text')}
        </li>
      </ol>
      <p class="muted small" style={{ margin: 0 }}>
        {t('machine.firstTime')}
      </p>
    </>
  );
}

/** On the machine (http://192.168.4.1): pick the downloaded files and upload them. */
function Uploader() {
  const [files, setFiles] = useState<Record<UploadKind, File | null>>({ app: null, firmware: null });
  const [fileErr, setFileErr] = useState<Record<UploadKind, string | null>>({ app: null, firmware: null });
  const [state, setState] = useState<UploadState>(null);
  const st = device.state.value;
  const busy = !!st && (st.running || st.targetLevel > 0 || st.calActive);
  const uploading = !!state && 'pct' in state;

  const pick = async (kind: UploadKind, f: File | null) => {
    setState(null);
    setFiles((x) => ({ ...x, [kind]: f }));
    setFileErr((x) => ({ ...x, [kind]: null }));
    if (f) {
      const err = await checkUpdateFile(f, kind);
      setFileErr((x) => ({ ...x, [kind]: err }));
    }
  };
  const go = async () => {
    // The app first (no restart), then the firmware (restarts the machine).
    for (const kind of ['app', 'firmware'] as const) {
      const f = files[kind];
      if (!f) continue;
      setState({ kind, pct: 0 });
      const res = await upload(f, kind, (pct) => setState({ kind, pct }));
      if (!res.ok) {
        setState({ error: errorText(res.error) });
        return;
      }
      setState({ done: kind });
    }
  };
  const ready = (files.app || files.firmware) && !fileErr.app && !fileErr.firmware;

  return (
    <div class="stack" style={{ gap: '12px' }}>
      <p style={{ margin: 0 }}>{t('machine.upLead')}</p>
      {(['app', 'firmware'] as const).map((kind) => (
        <div key={kind} class="field">
          <label for={`up-${kind}`}>{kind === 'app' ? t('machine.appFile') : t('machine.firmwareFile')}</label>
          <input
            id={`up-${kind}`}
            type="file"
            accept=".bin,application/octet-stream"
            class="input"
            disabled={uploading}
            onChange={(e) => void pick(kind, e.currentTarget.files?.[0] ?? null)}
          />
          {fileErr[kind] && <span class="field-error">{fileErr[kind]}</span>}
        </div>
      ))}
      {busy && (
        <div class="advisory" role="note">
          <Icon name="info" />
          <p>{t('machine.stopFirst')}</p>
        </div>
      )}
      <button type="button" class="btn btn-primary btn-lg btn-block" disabled={!ready || busy || uploading} onClick={() => void go()}>
        <Icon name="upload" />
        {t('machine.upload')}
      </button>
      {state && 'pct' in state && (
        <div class="stack" style={{ gap: '4px' }} role="status">
          <span>{t(state.kind === 'app' ? 'machine.sendingApp' : 'machine.sendingFirmware', { pct: state.pct })}</span>
          <div class="meter" aria-hidden="true">
            <div style={{ width: `${state.pct}%` }} />
          </div>
          <span class="muted small">{t('machine.keepOn')}</span>
        </div>
      )}
      {state && 'done' in state && (
        <div class="done-head" role="status">
          <Icon name="circleCheck" />
          <span>{state.done === 'firmware' ? t('machine.doneFirmware') : t('machine.doneApp')}</span>
        </div>
      )}
      {state && 'done' in state && state.done === 'app' && !files.firmware && (
        <button type="button" class="btn btn-secondary btn-block" onClick={() => location.reload()}>
          <Icon name="rotateCw" />
          {t('machine.reload')}
        </button>
      )}
      {state && 'error' in state && (
        <p class="field-error" role="alert">
          {state.error}
        </p>
      )}
      <p class="muted small" style={{ margin: 0 }}>
        {t('machine.rescue')}
      </p>
    </div>
  );
}

function errorText(code?: string): string {
  switch (code) {
    case 'motor_running':
      return t('machine.errRunning');
    case 'not_firmware':
      return t('machine.notFirmware');
    case 'not_app_image':
      return t('machine.notApp');
    case 'busy':
      return t('machine.errBusy');
    case 'network':
      return t('machine.errNetwork');
    default:
      return t('machine.errOther', { code: code ?? '?' });
  }
}
