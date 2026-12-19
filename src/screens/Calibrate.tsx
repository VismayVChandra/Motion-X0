import { useEffect, useRef, useState } from 'preact/hooks';
import { device } from '../device/instance';
import { ESC_MAX_US, ESC_MIN_US, ESC_STOP_US, FACTORY_CALIBRATION, validCalibration } from '../device/protocol';
import type { Calibration } from '../device/types';
import { t } from '../i18n';
import { hrefFor, navigate } from '../router';
import { Icon } from '../ui/Icon';
import { levelName } from '../ui/session-bits';

/**
 * Speed calibration wizard. Works in "µs from stop" so forward and backward share one logic:
 * forward pulse = 1500 + m, backward pulse = 1500 − m. The machine does the safety: it slews the
 * pulse, pauses at stop before reversing, and leaves calibration on any stop, e-stop or lost link.
 */
type Side = 'fwd' | 'rev';
type Step = 'intro' | 'start' | 'levels' | 'review' | 'saving' | 'saved' | 'stopped';
type Mags = [number, number, number];

/** Largest distance from stop each side may use (the firmware's hard limits). */
const MAX_MAG: Record<Side, number> = { fwd: ESC_MAX_US - ESC_STOP_US, rev: ESC_STOP_US - ESC_MIN_US };
/** The sweep starts this far from stop and adds SWEEP_STEP every SWEEP_EVERY_MS. */
export const SWEEP_FROM = 20;
export const SWEEP_STEP = 5;
export const SWEEP_EVERY_MS = 1000;
const ADJUST_STEP = 5;
const SAVE_TIMEOUT_MS = 5000;

const toUs = (side: Side, mag: number) => (side === 'fwd' ? ESC_STOP_US + mag : ESC_STOP_US - mag);
const magOf = (us: number) => Math.abs(us - ESC_STOP_US);
/** The machine's output is on this side of stop (not still slowing down from the other side). */
export const onSide = (us: number | null | undefined, side: Side) => us != null && (side === 'fwd' ? us > ESC_STOP_US : us < ESC_STOP_US);
const levelMags = (c: Calibration, side: Side): Mags => c[side].map(magOf) as Mags;

/**
 * Levels for a newly found start point: keep the old spacing above the old start, then fit them
 * under the hard limit, 5 µs apart at least.
 */
export function suggestLevels(c: Calibration, side: Side, start: number): Mags {
  const oldStart = c.db[side === 'fwd' ? 0 : 1];
  const off = levelMags(c, side).map((m) => Math.max(ADJUST_STEP, m - oldStart));
  const out = off.map((o) => start + o) as Mags;
  out[2] = Math.min(out[2], MAX_MAG[side]);
  out[1] = Math.min(out[1], out[2] - ADJUST_STEP);
  out[0] = Math.max(start, Math.min(out[0], out[1] - ADJUST_STEP));
  return out;
}

export function Calibrate() {
  const st = device.state.value;
  const connected = device.link.value === 'connected';
  const calib = st?.calib ?? null;
  const reversible = st?.reversible ?? true;

  const [step, setStep] = useState<Step>('intro');
  const [side, setSide] = useState<Side>('fwd');
  const [checks, setChecks] = useState([false, false]);
  const [sweep, setSweep] = useState<number | null>(null); // commanded distance while sweeping
  const [atTop, setAtTop] = useState(false);
  const [start, setStart] = useState<Record<Side, number | null>>({ fwd: null, rev: null });
  const [levels, setLevels] = useState<Record<Side, Mags | null>>({ fwd: null, rev: null });
  const [running, setRunning] = useState<number | null>(null); // index of the level being run
  const [error, setError] = useState<string | null>(null);
  const seenActive = useRef(false);
  const stepRef = useRef(step);
  stepRef.current = step;

  const pulse = (s: Side, mag: number) => device.send({ cmd: 'cal_pulse', us: toUs(s, mag) });
  const toStop = () => device.send({ cmd: 'cal_pulse', us: ESC_STOP_US });

  // The machine left calibration (Stop, e-stop, lost link, a fault): say so, never carry on.
  useEffect(() => {
    if (st?.calActive) seenActive.current = true;
    const inside = step === 'start' || step === 'levels' || step === 'review';
    if (inside && seenActive.current && (!st?.calActive || !connected)) {
      setSweep(null);
      setRunning(null);
      setStep('stopped');
    }
  }, [st?.calActive, connected, step]);

  // Leaving the screen ends calibration (the motor ramps back to stop).
  useEffect(
    () => () => {
      const s = device.state.peek();
      if (s?.calActive && stepRef.current !== 'saving') device.send({ cmd: 'cal_end' });
    },
    [],
  );

  // Slow sweep: a little more every second until someone says "it's turning". It only moves on
  // once the machine's output has crossed to this side and caught up (after a reversal the motor
  // first slows down, pauses at stop, then comes up on the other side).
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (sweep === null) return;
    pulse(side, sweep);
    const id = setTimeout(() => {
      const out = device.state.peek()?.calUs;
      const caughtUp = sweep === SWEEP_FROM ? onSide(out, side) || out === ESC_STOP_US : onSide(out, side) && magOf(out!) >= sweep - SWEEP_STEP;
      if (!caughtUp) setTick((n) => n + 1);
      else if (sweep + SWEEP_STEP > MAX_MAG[side]) {
        setAtTop(true);
        setSweep(null);
        toStop();
      } else setSweep(sweep + SWEEP_STEP);
    }, SWEEP_EVERY_MS);
    return () => clearTimeout(id);
  }, [sweep, side, tick]);

  // Saving: wait for the machine to report the new values.
  useEffect(() => {
    if (step !== 'saving') return;
    const want = draft();
    if (st && !st.calActive && st.calib?.custom && want && st.calib.fwd.every((v, i) => v === want.fwd[i]) && st.calib.db[0] === want.db[0]) {
      setStep('saved');
      return;
    }
    const id = setTimeout(() => {
      setError(t('cal.saveFailed'));
      setStep('review');
    }, SAVE_TIMEOUT_MS);
    return () => clearTimeout(id);
  }, [step, st]);

  /** The calibration that will be saved (backward kept as it is on a one-way ESC). */
  function draft(): Calibration | null {
    const base = calib ?? FACTORY_CALIBRATION;
    const f = levels.fwd;
    if (!f || start.fwd === null) return null;
    const r = reversible ? levels.rev : levelMags(base, 'rev');
    const rStart = reversible ? start.rev : base.db[1];
    if (!r || rStart === null) return null;
    return { fwd: f.map((m) => toUs('fwd', m)) as Mags, rev: r.map((m) => toUs('rev', m)) as Mags, db: [start.fwd, rStart], custom: true };
  }

  const begin = () => {
    setError(null);
    seenActive.current = false;
    if (!device.send({ cmd: 'cal_start' })) return;
    setSide('fwd');
    setStart({ fwd: null, rev: null });
    setLevels({ fwd: null, rev: null });
    setAtTop(false);
    setStep('start');
  };
  const cancel = () => {
    setSweep(null);
    if (st?.calActive) device.send({ cmd: 'cal_end' });
    navigate('machine');
  };
  const turningNow = () => {
    if (!onSide(st?.calUs, side)) return; // still slowing down from the other direction
    const found = magOf(st!.calUs!);
    const s = Math.max(5, Math.min(150, found));
    setSweep(null);
    setStart((x) => ({ ...x, [side]: s }));
    const lv = suggestLevels(calib ?? FACTORY_CALIBRATION, side, s);
    setLevels((x) => ({ ...x, [side]: lv }));
    setRunning(0);
    pulse(side, lv[0]);
    setStep('levels');
  };
  const runLevel = (i: number | null) => {
    setRunning(i);
    const lv = levels[side];
    if (i === null || !lv) toStop();
    else pulse(side, lv[i]);
  };
  const adjust = (i: number, delta: number) => {
    const lv = levels[side];
    if (!lv) return;
    const next = [...lv] as Mags;
    next[i] += delta;
    setLevels((x) => ({ ...x, [side]: next }));
    if (running === i) pulse(side, next[i]);
  };
  const levelsDone = () => {
    setRunning(null);
    toStop();
    if (side === 'fwd' && reversible) {
      setSide('rev');
      setAtTop(false);
      setStep('start');
    } else setStep('review');
  };
  const save = () => {
    const d = draft();
    if (!d || !validCalibration(d, reversible)) {
      setError(t('cal.invalid'));
      return;
    }
    setError(null);
    device.send({ cmd: 'cal_save', fwd: d.fwd, rev: d.rev, db: d.db });
    setStep('saving');
  };

  const live = (
    <div class="mini-stats" aria-live="polite">
      <div class="mini-stat">
        <strong>{st?.calUs ?? ESC_STOP_US} µs</strong>
        <span>{t('cal.pulseNow')}</span>
      </div>
      <div class="mini-stat">
        <strong>{st?.rpm != null ? `${Math.round(st.rpm)} rpm` : '–'}</strong>
        <span>{st?.rpm != null ? t('cal.pedalSpeed') : t('cal.noSensor')}</span>
      </div>
    </div>
  );
  const sideName = side === 'fwd' ? t('therapist.dir_forward') : t('therapist.dir_backward');
  const stepNo = side === 'fwd' ? (step === 'start' ? 1 : 2) : step === 'start' ? 3 : 4;
  const total = reversible ? 4 : 2;

  return (
    <section class="screen" aria-labelledby="cal-title">
      <a class="link" href={hrefFor('machine')} onClick={(e) => (e.preventDefault(), cancel())}>
        <Icon name="chevronRight" size={18} class="flip" />
        {t('machine.title')}
      </a>
      <div class="stack" style={{ gap: '6px' }}>
        <p class="eyebrow">{t('cal.eyebrow')}</p>
        <h1 id="cal-title">{t('cal.title')}</h1>
      </div>

      {step === 'intro' && (
        <>
          <p class="muted">{t('cal.lead')}</p>
          <section class="card">
            <h2>{t('cal.beforeTitle')}</h2>
            {[t('cal.check1'), t('cal.check2')].map((label, i) => (
              <label key={i} class="check-row">
                <input type="checkbox" checked={checks[i]} onChange={(e) => setChecks(checks.map((c, j) => (j === i ? e.currentTarget.checked : c)))} />
                <span>{label}</span>
              </label>
            ))}
          </section>
          {!connected ? (
            <div class="advisory" role="note">
              <Icon name="wifiOff" />
              <p>{t('cal.needConnection')}</p>
            </div>
          ) : !calib ? (
            <div class="advisory" role="note">
              <Icon name="info" />
              <p>{t('cal.needFirmware')}</p>
            </div>
          ) : st && (st.running || st.targetLevel > 0 || st.fault) ? (
            <div class="advisory" role="note">
              <Icon name="info" />
              <p>{t('cal.needStopped')}</p>
            </div>
          ) : null}
          <button
            type="button"
            class="btn btn-primary btn-lg btn-block"
            disabled={!connected || !calib || !checks.every(Boolean) || !!st?.running || (st?.targetLevel ?? 0) > 0 || !!st?.fault}
            onClick={begin}
          >
            <Icon name="play" />
            {t('cal.begin')}
          </button>
        </>
      )}

      {step === 'start' && (
        <section class="card" aria-labelledby="cal-step">
          <p class="eyebrow">{t('cal.stepOf', { n: stepNo, m: total })}</p>
          <h2 id="cal-step">{t('cal.startTitle', { side: sideName })}</h2>
          <p>{t('cal.startText')}</p>
          {live}
          {atTop && (
            <div class="advisory" role="alert">
              <Icon name="triangleAlert" />
              <p>{t('cal.atTop')}</p>
            </div>
          )}
          {sweep === null ? (
            <button type="button" class="btn btn-primary btn-lg btn-block" onClick={() => (setAtTop(false), setSweep(SWEEP_FROM))}>
              <Icon name="play" />
              {start[side] === null ? t('cal.sweep') : t('cal.sweepAgain')}
            </button>
          ) : (
            <>
              {!onSide(st?.calUs, side) && (
                <p class="muted" role="status">
                  {t('cal.settling')}
                </p>
              )}
              <button type="button" class="btn btn-primary btn-xl btn-block" disabled={!onSide(st?.calUs, side)} onClick={turningNow}>
                <Icon name="check" />
                {t('cal.turning')}
              </button>
            </>
          )}
          {sweep !== null && (
            <button type="button" class="btn btn-secondary btn-block" onClick={() => (setSweep(null), toStop())}>
              <Icon name="pause" />
              {t('cal.pause')}
            </button>
          )}
        </section>
      )}

      {step === 'levels' && levels[side] && (
        <section class="card" aria-labelledby="cal-step">
          <p class="eyebrow">{t('cal.stepOf', { n: stepNo, m: total })}</p>
          <h2 id="cal-step">{t('cal.levelsTitle', { side: sideName })}</h2>
          <p>{t('cal.levelsText', { n: start[side] ?? 0 })}</p>
          {live}
          <div class="cal-levels">
            {levels[side]!.map((mag, i) => {
              const lv = levels[side]!;
              const min = i === 0 ? (start[side] ?? 5) : lv[i - 1] + ADJUST_STEP;
              const max = i === 2 ? MAX_MAG[side] : lv[i + 1] - ADJUST_STEP;
              return (
                <div key={i} class={`cal-level${running === i ? ' on' : ''}`}>
                  <button type="button" class="cal-run" aria-pressed={running === i} onClick={() => runLevel(running === i ? null : i)}>
                    <Icon name={running === i ? 'pause' : 'play'} />
                    <span>
                      <strong>
                        {i + 1} · {levelName(i + 1)}
                      </strong>
                      <small>{toUs(side, mag)} µs</small>
                    </span>
                  </button>
                  <div class="stepper" role="group" aria-label={t('cal.adjust', { level: levelName(i + 1) })}>
                    <button type="button" aria-label={t('cal.slower')} disabled={mag - ADJUST_STEP < min} onClick={() => adjust(i, -ADJUST_STEP)}>
                      <Icon name="minus" />
                    </button>
                    <output>
                      +{mag}
                      <small>µs</small>
                    </output>
                    <button type="button" aria-label={t('cal.faster')} disabled={mag + ADJUST_STEP > max} onClick={() => adjust(i, ADJUST_STEP)}>
                      <Icon name="plus" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          <p class="muted small">{t('cal.levelsHint')}</p>
          <button type="button" class="btn btn-primary btn-lg btn-block" onClick={levelsDone}>
            {side === 'fwd' && reversible ? t('cal.nextBackward') : t('cal.toReview')}
            <Icon name="chevronRight" />
          </button>
        </section>
      )}

      {(step === 'review' || step === 'saving') && (
        <section class="card" aria-labelledby="cal-step">
          <h2 id="cal-step">{t('cal.reviewTitle')}</h2>
          <Compare before={calib ?? FACTORY_CALIBRATION} after={draft()} reversible={reversible} />
          {error && (
            <p class="field-error" role="alert">
              {error}
            </p>
          )}
          <button type="button" class="btn btn-primary btn-lg btn-block" disabled={step === 'saving'} onClick={save}>
            <Icon name="save" />
            {step === 'saving' ? t('cal.saving') : t('cal.save')}
          </button>
        </section>
      )}

      {step === 'saved' && (
        <section class="card" aria-labelledby="cal-done">
          <div class="done-head">
            <Icon name="circleCheck" />
            <span id="cal-done">{t('cal.saved')}</span>
          </div>
          <p>{t('cal.savedText')}</p>
          <a class="btn btn-primary btn-lg btn-block" href={hrefFor('device')}>
            <Icon name="gauge" />
            {t('cal.tryIt')}
          </a>
          <a class="btn btn-secondary btn-block" href={hrefFor('machine')}>
            {t('cal.backToMachine')}
          </a>
        </section>
      )}

      {step === 'stopped' && (
        <section class="card" role="alert">
          <div class="advisory">
            <Icon name="octagonAlert" />
            <p>{t('cal.stoppedText')}</p>
          </div>
          <button type="button" class="btn btn-primary btn-lg btn-block" onClick={() => setStep('intro')}>
            {t('cal.again')}
          </button>
        </section>
      )}

      {step !== 'intro' && step !== 'saved' && step !== 'stopped' && (
        <button type="button" class="btn btn-ghost btn-block" onClick={cancel}>
          <Icon name="x" />
          {t('cal.cancel')}
        </button>
      )}
      <p class="muted small">{t('cal.safety')}</p>
    </section>
  );
}

/** Before / after table of the pulses. */
function Compare({ before, after, reversible }: { before: Calibration; after: Calibration | null; reversible: boolean }) {
  const rows: [string, number, number | undefined][] = [
    [t('cal.startF'), ESC_STOP_US + before.db[0], after ? ESC_STOP_US + after.db[0] : undefined],
    ...[0, 1, 2].map((i): [string, number, number | undefined] => [`${t('therapist.dir_forward')} ${i + 1} · ${levelName(i + 1)}`, before.fwd[i], after?.fwd[i]]),
  ];
  if (reversible) {
    rows.push([t('cal.startR'), ESC_STOP_US - before.db[1], after ? ESC_STOP_US - after.db[1] : undefined]);
    for (const i of [0, 1, 2]) rows.push([`${t('therapist.dir_backward')} ${i + 1} · ${levelName(i + 1)}`, before.rev[i], after?.rev[i]]);
  }
  return (
    <table class="cal-table">
      <thead>
        <tr>
          <th scope="col">{t('cal.colWhat')}</th>
          <th scope="col">{t('cal.colBefore')}</th>
          <th scope="col">{t('cal.colAfter')}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([label, b, a]) => (
          <tr key={label}>
            <th scope="row">{label}</th>
            <td>{b} µs</td>
            <td class={a !== undefined && a !== b ? 'changed' : ''}>{a !== undefined ? `${a} µs` : '–'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
