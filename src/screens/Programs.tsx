import { useState } from 'preact/hooks';
import { t, tn } from '../i18n';
import { hrefFor, navigate, route, routeParam } from '../router';
import { setupChoice } from '../session/instance';
import { setsTotalSec } from '../session/patterns';
import { AREAS, isAreaId, programById, programPlanInput, programsIn, programWeeks, type ProgramDef } from '../session/programs';
import { planStore, sanitizePlan, type Plan } from '../store/plan';
import { settingsStore } from '../store/settings';
import { duration } from '../ui/format';
import { Icon } from '../ui/Icon';
import { levelName, patternLabel } from '../ui/session-bits';

const Disclaimer = () => (
  <div class="advisory" role="note">
    <Icon name="info" />
    <p style={{ margin: 0 }}>{t('programs.disclaimer')}</p>
  </div>
);

/** Exercise programs: body areas → programs → one program in full. */
export function Programs() {
  if (route.value === 'program') return <ProgramDetail id={routeParam.value} />;
  const area = routeParam.value;
  return isAreaId(area) ? <AreaPrograms area={area} /> : <AreaList />;
}

function AreaList() {
  return (
    <section class="screen" aria-labelledby="programs-title">
      <div class="stack" style={{ gap: '6px' }}>
        <p class="eyebrow">{t('programs.eyebrow')}</p>
        <h1 id="programs-title">{t('programs.title')}</h1>
        <p class="muted">{t('programs.lead')}</p>
      </div>
      <div class="list">
        {AREAS.map((a) => (
          <a key={a.id} class="list-item list-link" href={hrefFor('programs', a.id)}>
            <span class="li-ic">
              <Icon name={a.icon} />
            </span>
            <div class="stack">
              <strong>{t(`area.${a.id}.title`)}</strong>
              <span>{t(`area.${a.id}.desc`)}</span>
              <span class="muted small">{tn('programs.count', programsIn(a.id).length)}</span>
            </div>
            <Icon name="chevronRight" />
          </a>
        ))}
      </div>
      <MotionsExplained />
      <Disclaimer />
    </section>
  );
}

/** What each motion of the machine does (shared by every program). */
function MotionsExplained() {
  return (
    <section class="card" aria-labelledby="motions-title">
      <h2 id="motions-title">{t('programs.motionsTitle')}</h2>
      {(['forward', 'backward', 'alternate'] as const).map((d) => (
        <p key={d} style={{ margin: 0 }}>
          <strong>{t(`therapist.dir_${d}`)}.</strong> {t(`programs.motion_${d}`)}
        </p>
      ))}
    </section>
  );
}

function AreaPrograms({ area }: { area: (typeof AREAS)[number]['id'] }) {
  return (
    <section class="screen" aria-labelledby="area-title">
      <a class="link" href={hrefFor('programs')}>
        <Icon name="chevronRight" size={18} class="flip" />
        {t('programs.allAreas')}
      </a>
      <div class="stack" style={{ gap: '6px' }}>
        <p class="eyebrow">{t('programs.eyebrow')}</p>
        <h1 id="area-title">{t(`area.${area}.title`)}</h1>
        <p class="muted">{t(`area.${area}.desc`)}</p>
      </div>
      <div class="list">
        {programsIn(area).map((p) => (
          <a key={p.id} class="list-item list-link" href={hrefFor('program', p.id)}>
            <div class="stack">
              <strong>{t(`programs.${p.id}.title`)}</strong>
              <span>{t(`programs.${p.id}.goal`)}</span>
              <span class="muted small">{doseLine(p)}</span>
            </div>
            <Icon name="chevronRight" />
          </a>
        ))}
      </div>
      <Disclaimer />
    </section>
  );
}

/** "To-and-fro · Level 1 · 5 min · 2× a day · 3 weeks" */
function doseLine(p: ProgramDef): string {
  const len = p.pattern === 'sets' && p.sets ? duration(setsTotalSec(p.sets)) : t('fmt.min', { n: p.durationMin });
  return [
    t(`therapist.dir_${p.direction}`),
    t('level.label', { n: p.level }),
    len,
    t('programs.perDay', { n: p.sessionsPerDay }),
    t('programs.weeks', { n: p.weeks }),
  ].join(' · ');
}

const daysCount = (p: ProgramDef) => p.days.filter(Boolean).length;

function ProgramDetail({ id }: { id: string | null }) {
  const p = programById(id);
  const current = planStore.plan.value;
  const therapist = settingsStore.settings.value.role === 'therapist';
  const [name, setName] = useState(current?.patientName ?? '');
  const [error, setError] = useState<string | null>(null);
  if (!p) {
    return (
      <section class="screen">
        <h1>{t('programs.notFound')}</h1>
        <a class="btn btn-primary btn-lg btn-block" href={hrefFor('programs')}>
          {t('programs.allAreas')}
        </a>
      </section>
    );
  }
  const input = programPlanInput(p, name.trim() || 'A', current, t(`programs.${p.id}.goal`));
  const preview = sanitizePlan({
    ...input,
    startedAt: 1,
    updatedAt: 1,
    progressFrom: 1,
  }) as Plan;
  const weeks = programWeeks(p, preview);
  const mayUse = therapist || !current || current.changes === 'free';
  const isCurrent = current?.programId === p.id;

  const use = () => {
    if (!name.trim()) {
      setError(t('therapist.nameError'));
      return;
    }
    if (planStore.save(programPlanInput(p, name, current, t(`programs.${p.id}.goal`)))) navigate('home');
  };
  const tryOnce = () => {
    setupChoice.value = {
      minutes: p.durationMin,
      level: p.level,
      pattern: p.pattern === 'sets' ? 'intervals' : p.pattern,
      direction: p.direction,
    };
    navigate('setup');
  };

  return (
    <section class="screen" aria-labelledby="program-title">
      <a class="link" href={hrefFor('programs', p.area)}>
        <Icon name="chevronRight" size={18} class="flip" />
        {t(`area.${p.area}.title`)}
      </a>
      <div class="stack" style={{ gap: '6px' }}>
        <p class="eyebrow">{t(`area.${p.area}.title`)}</p>
        <h1 id="program-title">{t(`programs.${p.id}.title`)}</h1>
        <p class="lead">{t(`programs.${p.id}.goal`)}</p>
      </div>

      <section class="card" aria-labelledby="how-title">
        <h2 id="how-title">{t('programs.howTitle')}</h2>
        <dl class="report-dl">
          <div>
            <dt>{t('therapist.direction')}</dt>
            <dd>
              {t(`therapist.dir_${p.direction}`)}
              {p.direction === 'alternate' ? ` · ${t('setup.alternateEvery', { n: p.alternateMin })}` : ''}
            </dd>
          </div>
          <div>
            <dt>{t('device.speedLevel')}</dt>
            <dd>
              {p.level} · {levelName(p.level)}
              {p.maxLevel > p.level ? ` → ${t('programs.upTo', { n: p.maxLevel })}` : ''}
            </dd>
          </div>
          <div>
            <dt>{t('setup.pattern')}</dt>
            <dd>
              {patternLabel(p.pattern)}
              {p.pattern === 'sets' && p.sets
                ? ` · ${t('setup.setsSummary', { count: p.sets.count, work: duration(p.sets.workSec), rest: duration(p.sets.restSec) })}`
                : ''}
            </dd>
          </div>
          <div>
            <dt>{t('programs.schedule')}</dt>
            <dd>
              {t('programs.scheduleValue', {
                perDay: p.sessionsPerDay,
                days: daysCount(p),
                weeks: p.weeks,
              })}
            </dd>
          </div>
        </dl>
      </section>

      <section class="card" aria-labelledby="why-title">
        <h2 id="why-title">{t('programs.whyTitle')}</h2>
        <p style={{ margin: 0 }}>{t(`programs.${p.id}.why`)}</p>
      </section>

      <section class="card" aria-labelledby="weeks-title">
        <h2 id="weeks-title">{t('programs.weekByWeek')}</h2>
        <ol class="plain-list">
          {weeks.map((w, i) => (
            <li key={i}>
              <strong>{t('programs.weekN', { n: i + 1 })}:</strong>{' '}
              {w.pattern === 'sets' ? t('therapist.progSets', { n: w.sets.count }) : t('fmt.min', { n: w.durationMin })} · {t('level.label', { n: w.level })}
              {i > 0 && p.progression.enabled ? ` (${t('programs.ifComfortable')})` : ''}
            </li>
          ))}
        </ol>
        <p class="muted small" style={{ margin: 0 }}>
          {p.progression.enabled ? t('programs.progressionNote', { gate: p.progression.comfortGate }) : t('programs.noProgression')}
        </p>
      </section>

      <section class="card" aria-labelledby="safety-title">
        <h2 id="safety-title">{t('programs.safetyTitle')}</h2>
        <ul class="plain-list">
          <li>{t('programs.safetyComfort', { n: p.comfortLimit })}</li>
          {p.painCheck && <li>{t('programs.safetyPain', { n: p.painLimit })}</li>}
          <li>{t('programs.safetyStop')}</li>
        </ul>
      </section>

      <Disclaimer />

      {isCurrent && (
        <p class="saved-msg" role="status">
          <Icon name="circleCheck" />
          {t('programs.current')}
        </p>
      )}

      {mayUse ? (
        <div class="stack" style={{ gap: '10px' }}>
          {!current && (
            <div class="field">
              <label for="prog-name">{therapist ? t('therapist.name') : t('programs.yourName')}</label>
              <input
                id="prog-name"
                class="input"
                value={name}
                maxLength={60}
                autoComplete="off"
                aria-invalid={error ? true : undefined}
                onInput={(e) => {
                  setName(e.currentTarget.value);
                  setError(null);
                }}
              />
              {error && <span class="field-error">{error}</span>}
            </div>
          )}
          <button type="button" class="btn btn-primary btn-xl btn-block" onClick={use}>
            <Icon name="save" />
            {therapist ? (current ? t('programs.useFor', { name: current.patientName }) : t('programs.createPlan')) : t('programs.use')}
          </button>
          {current && <p class="muted small">{t('programs.replaces')}</p>}
        </div>
      ) : (
        <div class="card-tonal">
          <Icon name="clipboard" />
          <span>{t('programs.askTherapist')}</span>
        </div>
      )}
      {!therapist && (!current || current.changes === 'free') && (
        <button type="button" class="btn btn-secondary btn-lg btn-block" onClick={tryOnce}>
          <Icon name="play" />
          {t('programs.tryOnce')}
        </button>
      )}
    </section>
  );
}
