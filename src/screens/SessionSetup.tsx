import { device } from '../device/instance';
import { t } from '../i18n';
import { hrefFor, navigate } from '../router';
import { runner, setupChoice } from '../session/instance';
import { clampChoice, DEFAULT_ALTERNATE_MIN, sessionConfigFor, setupOptions } from '../session/prescription';
import { useState } from 'preact/hooks';
import { todaysPlan } from '../store/activePlan';
import { PainCheck } from '../ui/PainCheck';
import { duration } from '../ui/format';
import { Icon } from '../ui/Icon';
import { levelName, PatternIcon, patternDesc, patternLabel } from '../ui/session-bits';
import { NotReadyNotice } from './DeviceScreen';

export const DURATION_OPTIONS = [2, 5, 10, 15, 20] as const;

export function SessionSetup() {
  const plan = todaysPlan();
  const [askingPain, setAskingPain] = useState(false);
  const opt = setupOptions(plan);
  const choice = clampChoice(setupChoice.value, plan);
  const set = (patch: Partial<typeof choice>) => (setupChoice.value = clampChoice({ ...choice, ...patch }, plan));
  const config = sessionConfigFor(choice, plan);
  const isSets = config.pattern === 'sets' && !!plan;
  // Read signals so the screen updates as the connection changes.
  void device.link.value;
  void device.state.value;
  void runner.status.value;
  const block = runner.canStart();

  if (block === 'already_running') {
    return (
      <section class="screen">
        <h1>{t('setup.running')}</h1>
        <a class="btn btn-primary btn-xl btn-block" href={hrefFor('live')}>
          <Icon name="timer" />
          {t('home.return')}
        </a>
      </section>
    );
  }

  const start = () => {
    if (plan?.painCheck) setAskingPain(true);
    else go(null);
  };
  const go = (prePain: number | null) => {
    setAskingPain(false);
    const ok = runner.start({ ...config, prePain });
    if (ok) navigate('live');
  };

  if (askingPain && plan) {
    return (
      <section class="screen" aria-label={t('setup.title')}>
        <PainCheck limit={plan.painLimit} onStart={go} onCancel={() => setAskingPain(false)} />
      </section>
    );
  }
  const planText = plan ? t('setup.planIs', { level: plan.level, min: plan.durationMin }) : '';

  return (
    <section class="screen" aria-labelledby="setup-title">
      <div class="stack">
        <p class="eyebrow">{t('setup.eyebrow')}</p>
        <h1 id="setup-title">{t('setup.title')}</h1>
      </div>

      {plan && opt.locked && (
        <div class="card-tonal">
          <Icon name="clipboard" />
          <span>{t('setup.locked')}</span>
        </div>
      )}
      {plan && !opt.locked && plan.changes === 'easier' && <p class="muted small">{t('setup.easier')}</p>}

      {plan &&
        !opt.locked &&
        (choice.level === plan.level &&
        choice.minutes === plan.durationMin &&
        choice.pattern === plan.pattern &&
        choice.direction === plan.direction ? (
          <div class="card-tonal">
            <Icon name="clipboard" />
            <span>
              {planText} {t('setup.planSelected')}
            </span>
          </div>
        ) : (
          <div class="card-tonal" style={{ alignItems: 'center' }}>
            <Icon name="clipboard" />
            <span style={{ flex: 1 }}>{planText}</span>
            <button
              type="button"
              class="btn btn-tonal"
              style={{
                minHeight: '48px',
                padding: '8px 14px',
                background: 'var(--surface)',
              }}
              onClick={() =>
                set({
                  level: plan.level,
                  minutes: plan.durationMin,
                  pattern: plan.pattern,
                  direction: plan.direction,
                })
              }
            >
              {t('setup.usePlan')}
            </button>
          </div>
        ))}

      {isSets && plan && (
        <div class="card-tonal">
          <Icon name="timer" />
          <span>
            {t('setup.setsSummary', {
              count: plan.sets.count,
              work: duration(plan.sets.workSec),
              rest: duration(plan.sets.restSec),
            })}
          </span>
        </div>
      )}

      {!isSets && opt.durations.length > 1 && (
        <fieldset>
          <legend>{t('setup.howLong')}</legend>
          <div class="chips" role="radiogroup" aria-label={t('setup.duration')}>
            {opt.durations.map((m) => (
              <button
                key={m}
                type="button"
                class="seg-btn"
                role="radio"
                aria-checked={choice.minutes === m}
                aria-label={t('setup.minutesAria', { n: m })}
                onClick={() => set({ minutes: m })}
              >
                <span class="seg-main">{m}</span>
                <span class="seg-sub">{t('unit.min')}</span>
              </button>
            ))}
          </div>
        </fieldset>
      )}

      {opt.levels.length > 1 && (
        <fieldset>
          <legend>{t('device.speedLevel')}</legend>
          <div class="seg" role="radiogroup" aria-label={t('device.speedLevel')}>
            {opt.levels.map((l) => (
              <button
                key={l}
                type="button"
                class="seg-btn"
                role="radio"
                aria-checked={choice.level === l}
                aria-label={t('level.aria', { n: l, name: levelName(l) })}
                onClick={() => set({ level: l })}
              >
                <span class="seg-main">{l}</span>
                <span class="seg-sub">{levelName(l)}</span>
              </button>
            ))}
          </div>
        </fieldset>
      )}

      {opt.patterns.length > 1 && (
        <fieldset>
          <legend>{t('setup.pattern')}</legend>
          <div class="stack" style={{ gap: '8px' }} role="radiogroup" aria-label={t('setup.pattern')}>
            {opt.patterns.map((p) => {
              const sel = choice.pattern === p;
              return (
                <button key={p} type="button" class="opt" role="radio" aria-checked={sel} onClick={() => set({ pattern: p })}>
                  <PatternIcon pattern={p} />
                  <span class="opt-text">
                    <strong>{patternLabel(p)}</strong>
                    <span>{patternDesc(p)}</span>
                  </span>
                  <span class="opt-check">{sel && <Icon name="check" />}</span>
                </button>
              );
            })}
          </div>
        </fieldset>
      )}

      {opt.directions.length > 1 ? (
        <fieldset>
          <legend>{t('therapist.direction')}</legend>
          <div class="seg" role="radiogroup" aria-label={t('therapist.direction')}>
            {opt.directions.map((d) => (
              <button
                key={d}
                type="button"
                class="seg-btn"
                role="radio"
                aria-checked={choice.direction === d}
                onClick={() => set({ direction: d })}
              >
                <span class="seg-main" style={{ fontSize: '17px' }}>
                  {t(`therapist.dir_${d}`)}
                </span>
                {d === 'alternate' && (
                  <span class="seg-sub">{t('setup.alternateEvery', { n: plan?.alternateMin ?? DEFAULT_ALTERNATE_MIN })}</span>
                )}
              </button>
            ))}
          </div>
          {choice.direction !== 'forward' && <p class="muted small">{t('therapist.directionDesc')}</p>}
        </fieldset>
      ) : (
        opt.directions[0] !== 'forward' && (
          <div class="card-tonal">
            <Icon name="arrowLeftRight" />
            <span>{t('setup.directionFixed', { dir: t(`therapist.dir_${opt.directions[0]}`) })}</span>
          </div>
        )
      )}

      <p class="muted small" style={{ textAlign: 'center' }}>
        {t('setup.summary', {
          min: Math.ceil(config.durationSec / 60),
          level: config.level,
          pattern: patternLabel(config.pattern),
        })}
      </p>

      {block === 'not_connected' && (
        <div class="card-tonal">
          <Icon name="wifiOff" />
          <span>
            {t('setup.connectFirst')} <a href={hrefFor('device')}>{t('setup.goDevice')}</a>
          </span>
        </div>
      )}
      {block === 'estop' && (
        <div class="advisory" role="status">
          <Icon name="triangleAlert" />
          <div>
            <strong>{t('device.estopTitle')}</strong>
            <p>
              {t('setup.estopReset')} <a href={hrefFor('device')}>{t('setup.goDevice')}</a>
            </p>
          </div>
        </div>
      )}

      {block === 'not_ready' && <NotReadyNotice fault={device.state.value?.fault ?? null} />}

      <button type="button" class="btn btn-primary btn-xl btn-block" disabled={block !== null} onClick={start}>
        <Icon name="play" />
        {t('setup.start')}
      </button>
    </section>
  );
}
