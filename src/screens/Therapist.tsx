import { useState } from 'preact/hooks';
import { t } from '../i18n';
import { addDays, averageComfort, averagePain, comfortTrend, painTrend, todayProgress, weeklyAdherence } from '../progress/stats';
import { hrefFor } from '../router';
import {
  DEFAULT_SETS,
  PATTERN_IDS,
  SETS_COUNT_MAX,
  SETS_REST_SEC,
  SETS_WORK_MIN,
  setsTotalSec,
  type PatternId,
  type SetsConfig,
  type SpeedLevel,
} from '../session/patterns';
import {
  ALL_DAYS,
  ALTERNATE_MIN,
  DIRECTIONS,
  COMFORT_GATE_MAX,
  COMFORT_GATE_MIN,
  COMFORT_LIMIT_MAX,
  COMFORT_LIMIT_MIN,
  DEFAULT_PAIN_LIMIT,
  DEFAULT_PROGRESSION,
  MAX_SESSIONS_PER_DAY,
  PAIN_LIMIT_MAX,
  PAIN_LIMIT_MIN,
  PATIENT_CHANGES,
  PLAN_DURATIONS,
  PROGRESSION_EVERY,
  PROGRESSION_MIN_SESSIONS,
  planStore,
  type ExerciseDays,
  type PatientChanges,
  type Plan,
  type Progression,
} from '../store/plan';
import { activePlan } from '../store/activePlan';
import { programById, programWeekNow } from '../session/programs';
import { planShareUrl } from '../store/planShare';
import qrcode from 'qrcode-generator';
import { meta } from '../i18n';
import { Switch } from '../ui/controls';
import { setTherapistPin } from '../ui/PinGate';
import { COMFORT_ADVICE_THRESHOLD, isLowComfortScore, sessionStore, type SessionRecord } from '../store/sessions';
import { settingsStore } from '../store/settings';
import { ComfortLineChart, PainLineChart } from '../ui/charts';
import { Icon } from '../ui/Icon';
import { duration, shortDate, when } from '../ui/format';
import { ComfortChip, levelName, PatternIcon, patternDesc, patternLabel } from '../ui/session-bits';

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('') || '?';

/** Short weekday name, Monday = 0, in the app's language. */
const weekdayShort = (i: number) => new Date(2026, 0, 5 + i).toLocaleDateString(meta.value.locale, { weekday: 'short' });

/** Therapist view (Home tab when the role is Therapist). */
export function TherapistDashboard() {
  const plan = planStore.plan.value;
  const sessions = sessionStore.sessions.value;

  return (
    <section class="screen" aria-labelledby="therapist-title">
      <h1 id="therapist-title" class="visually-hidden">
        {t('therapist.title')}
      </h1>
      <div class="patient-head">
        <span class="avatar" aria-hidden="true">
          {plan ? initials(plan.patientName) : <Icon name="user" />}
        </span>
        <div class="stack" style={{ gap: 0, flex: 1, minWidth: 0 }}>
          <strong style={{ fontSize: '20px' }}>{plan?.patientName ?? t('therapist.noPatient')}</strong>
          <span class="muted small">
            {plan ? t('therapist.planSince', { date: shortDate(plan.startedAt) }) : t('therapist.createToStart')}
          </span>
        </div>
        <span class="badge neutral">
          <Icon name="stethoscope" />
          {t('role.therapist')}
        </span>
      </div>
      <div class={`desk-grid${plan ? ' summary-first' : ''}`}>
        <div class="desk-col">
          <ProgramCard plan={plan} />
          <PlanForm plan={plan} />
        </div>
        <div class="desk-col">
          {plan && <AdherenceCard plan={plan} sessions={sessions} />}
          {plan?.progression.enabled && <ProgressionCard />}
          <a class="btn btn-secondary btn-block" href={hrefFor('summary', '7')}>
            <Icon name="fileText" />
            {t('summary.open')}
          </a>
          {plan && <ShareCard plan={plan} />}
          <PinCard />
          <ComfortCard sessions={sessions} />
          {plan && painTrend(sessions, 10).length > 0 && (
            <section class="card" aria-labelledby="pain-t-title">
              <div class="chart-head">
                <div>
                  <h2 id="pain-t-title">{t('history.pain')}</h2>
                  <p>{t('therapist.painSub', { n: painTrend(sessions, 10).length, avg: averagePain(sessions, addDays(Date.now(), -6)) ?? '–' })}</p>
                </div>
              </div>
              <PainLineChart points={painTrend(sessions, 10)} limit={plan.painLimit} />
            </section>
          )}
          <LatestSessions sessions={sessions} />
          <button type="button" class="btn btn-secondary btn-block" onClick={() => settingsStore.update({ role: 'patient' })}>
            <Icon name="arrowLeftRight" />
            {t('therapist.toPatient')}
          </button>
        </div>
      </div>
    </section>
  );
}

/** The program the plan came from (with its reasoning), or a way into the library. */
function ProgramCard({ plan }: { plan: Plan | null }) {
  const prog = programById(plan?.programId);
  const week = plan ? programWeekNow(plan) : 1;
  return (
    <section class="card" aria-labelledby="prog-lib-title">
      <h2 id="prog-lib-title">{prog ? t(`programs.${prog.id}.title`) : t('programs.startFrom')}</h2>
      {prog ? (
        <>
          <p class="muted small" style={{ margin: 0 }}>
            {t(`area.${prog.area}.title`)} ·{' '}
            {week > prog.weeks ? t('programs.weekDone', { m: prog.weeks }) : t('programs.weekOf', { n: week, m: prog.weeks })}
          </p>
          <p style={{ margin: 0 }}>
            <strong>{t('programs.whyTitle')}:</strong> {t(`programs.${prog.id}.why`)}
          </p>
        </>
      ) : (
        <p class="muted" style={{ margin: 0 }}>
          {t('programs.startFromDesc')}
        </p>
      )}
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        {prog && (
          <a class="btn btn-tonal" href={hrefFor('program', prog.id)}>
            {t('programs.view')}
          </a>
        )}
        <a class="btn btn-secondary" href={hrefFor('programs')}>
          <Icon name="book" />
          {prog ? t('programs.change') : t('programs.browse')}
        </a>
      </div>
    </section>
  );
}

function PlanForm({ plan }: { plan: Plan | null }) {
  const [name, setName] = useState(plan?.patientName ?? '');
  const [level, setLevel] = useState<SpeedLevel>(plan?.level ?? 1);
  const [minutes, setMinutes] = useState<number>(plan?.durationMin ?? 10);
  const [perDay, setPerDay] = useState(plan?.sessionsPerDay ?? 2);
  const [note, setNote] = useState(plan?.note ?? '');
  const [pattern, setPattern] = useState<PatternId>(plan?.pattern ?? 'warmup');
  const [sets, setSets] = useState<SetsConfig>(plan?.sets ?? DEFAULT_SETS);
  const [maxLevel, setMaxLevel] = useState<SpeedLevel>(plan?.maxLevel ?? 3);
  const [changes, setChanges] = useState<PatientChanges>(plan?.changes ?? 'free');
  const [limit, setLimit] = useState(plan?.comfortLimit ?? COMFORT_ADVICE_THRESHOLD);
  const [days, setDays] = useState<ExerciseDays>(plan?.days ?? [...ALL_DAYS]);
  const [prog, setProg] = useState<Progression>(plan?.progression ?? DEFAULT_PROGRESSION);
  const [painCheck, setPainCheck] = useState(plan?.painCheck ?? false);
  const [painLimit, setPainLimit] = useState(plan?.painLimit ?? DEFAULT_PAIN_LIMIT);
  const [direction, setDirection] = useState<Plan['direction']>(plan?.direction ?? 'forward');
  const [altMin, setAltMin] = useState(plan?.alternateMin ?? 2);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const touch = () => setSaved(false);

  const dirty =
    !plan ||
    name.trim() !== plan.patientName ||
    level !== plan.level ||
    // A sets plan's length comes from its sets, so the minutes chips do not apply to it.
    (pattern !== 'sets' && minutes !== plan.durationMin) ||
    perDay !== plan.sessionsPerDay ||
    note.trim() !== plan.note ||
    pattern !== plan.pattern ||
    sets.count !== plan.sets.count ||
    sets.workSec !== plan.sets.workSec ||
    sets.restSec !== plan.sets.restSec ||
    maxLevel !== plan.maxLevel ||
    changes !== plan.changes ||
    limit !== plan.comfortLimit ||
    days.some((d, i) => d !== plan.days[i]) ||
    JSON.stringify(prog) !== JSON.stringify(plan.progression) ||
    painCheck !== plan.painCheck ||
    painLimit !== plan.painLimit ||
    direction !== plan.direction ||
    altMin !== plan.alternateMin;

  const save = (e: Event) => {
    e.preventDefault();
    if (!name.trim()) {
      setError(t('therapist.nameError'));
      return;
    }
    setError(null);
    planStore.save({
      patientName: name,
      level,
      durationMin: minutes,
      sessionsPerDay: perDay,
      note,
      pattern,
      sets,
      maxLevel,
      changes,
      comfortLimit: limit,
      days,
      progression: prog,
      painCheck,
      painLimit,
      direction,
      alternateMin: altMin,
      programId: plan?.programId ?? '',
    });
    setSaved(true);
  };

  const reset = () => {
    setName(plan?.patientName ?? '');
    setLevel(plan?.level ?? 1);
    setMinutes(plan?.durationMin ?? 10);
    setPerDay(plan?.sessionsPerDay ?? 2);
    setNote(plan?.note ?? '');
    setPattern(plan?.pattern ?? 'warmup');
    setSets(plan?.sets ?? DEFAULT_SETS);
    setMaxLevel(plan?.maxLevel ?? 3);
    setChanges(plan?.changes ?? 'free');
    setLimit(plan?.comfortLimit ?? COMFORT_ADVICE_THRESHOLD);
    setDays(plan?.days ?? [...ALL_DAYS]);
    setProg(plan?.progression ?? DEFAULT_PROGRESSION);
    setPainCheck(plan?.painCheck ?? false);
    setPainLimit(plan?.painLimit ?? DEFAULT_PAIN_LIMIT);
    setDirection(plan?.direction ?? 'forward');
    setAltMin(plan?.alternateMin ?? 2);
    setError(null);
  };
  const pickLevel = (l: SpeedLevel) => {
    setLevel(l);
    if (l > maxLevel) setMaxLevel(l); // the maximum is never below the prescribed level
    touch();
  };

  return (
    <form class="card" aria-labelledby="plan-title" onSubmit={save} noValidate>
      <div class="row-between">
        <h2 id="plan-title">{plan ? t('therapist.plan') : t('therapist.createPlan')}</h2>
        {plan && (
          <span class="muted" style={{ fontSize: '14px' }}>
            {t('therapist.edited', { date: shortDate(plan.updatedAt) })}
          </span>
        )}
      </div>

      <div class="field">
        <label for="plan-name">{t('therapist.name')}</label>
        <input
          id="plan-name"
          class="input"
          value={name}
          maxLength={60}
          autoComplete="off"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'plan-name-err' : undefined}
          onInput={(e) => {
            setName(e.currentTarget.value);
            touch();
          }}
        />
        {error && (
          <span id="plan-name-err" class="field-error">
            {error}
          </span>
        )}
      </div>

      <fieldset>
        <legend style={{ fontSize: '16px', marginBottom: '6px' }}>{t('device.speedLevel')}</legend>
        <div class="seg" role="radiogroup" aria-label={t('device.speedLevel')}>
          {([1, 2, 3] as SpeedLevel[]).map((l) => (
            <button
              key={l}
              type="button"
              class="seg-btn"
              role="radio"
              aria-checked={level === l}
              aria-label={t('level.aria', { n: l, name: levelName(l) })}
              onClick={() => pickLevel(l)}
            >
              <span class="seg-main">{l}</span>
              <span class="seg-sub">{levelName(l)}</span>
            </button>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend style={{ fontSize: '16px', marginBottom: '6px' }}>{t('setup.pattern')}</legend>
        <div class="stack" style={{ gap: '8px' }} role="radiogroup" aria-label={t('setup.pattern')}>
          {PATTERN_IDS.map((p) => (
            <button
              key={p}
              type="button"
              class="opt"
              role="radio"
              aria-checked={pattern === p}
              onClick={() => {
                setPattern(p);
                touch();
              }}
            >
              <PatternIcon pattern={p} />
              <span class="opt-text">
                <strong>{patternLabel(p)}</strong>
                <span>{patternDesc(p)}</span>
              </span>
              <span class="opt-check">{pattern === p && <Icon name="check" />}</span>
            </button>
          ))}
        </div>
      </fieldset>

      {pattern === 'sets' ? (
        <SetsEditor
          sets={sets}
          onChange={(s) => {
            setSets(s);
            touch();
          }}
        />
      ) : (
      <fieldset>
        <legend style={{ fontSize: '16px', marginBottom: '6px' }}>{t('therapist.duration')}</legend>
        <div class="chips" role="radiogroup" aria-label={t('therapist.duration')}>
          {PLAN_DURATIONS.map((m) => (
            <button
              key={m}
              type="button"
              class="seg-btn"
              role="radio"
              aria-checked={minutes === m}
              aria-label={t('setup.minutesAria', { n: m })}
              onClick={() => {
                setMinutes(m);
                touch();
              }}
            >
              <span class="seg-main">{m}</span>
              <span class="seg-sub">{t('unit.min')}</span>
            </button>
          ))}
        </div>
      </fieldset>
      )}

      <div class="field">
        <span id="perday-label" style={{ fontWeight: 650 }}>
          {t('therapist.perDay')}
        </span>
        <div class="stepper" role="group" aria-labelledby="perday-label">
          <button
            type="button"
            aria-label={t('therapist.fewer')}
            disabled={perDay <= 1}
            onClick={() => {
              setPerDay(perDay - 1);
              touch();
            }}
          >
            <Icon name="minus" />
          </button>
          <output aria-live="polite">
            {perDay}
            <small>{t('therapist.perDayUnit')}</small>
          </output>
          <button
            type="button"
            aria-label={t('therapist.more')}
            disabled={perDay >= MAX_SESSIONS_PER_DAY}
            onClick={() => {
              setPerDay(perDay + 1);
              touch();
            }}
          >
            <Icon name="plus" />
          </button>
        </div>
      </div>

      <h3 class="eyebrow" style={{ margin: '8px 0 0' }}>{t('therapist.personal')}</h3>

      <fieldset>
        <legend style={{ fontSize: '16px', marginBottom: '2px' }}>{t('therapist.maxLevel')}</legend>
        <p class="muted small" style={{ margin: '0 0 6px' }}>
          {t('therapist.maxLevelDesc')}
        </p>
        <div class="seg" role="radiogroup" aria-label={t('therapist.maxLevel')}>
          {([1, 2, 3] as SpeedLevel[]).map((l) => (
            <button
              key={l}
              type="button"
              class="seg-btn"
              role="radio"
              aria-checked={maxLevel === l}
              aria-label={t('level.aria', { n: l, name: levelName(l) })}
              disabled={l < level}
              onClick={() => {
                setMaxLevel(l);
                touch();
              }}
            >
              <span class="seg-main">{l}</span>
              <span class="seg-sub">{levelName(l)}</span>
            </button>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend style={{ fontSize: '16px', marginBottom: '2px' }}>{t('therapist.direction')}</legend>
        <p class="muted small" style={{ margin: '0 0 6px' }}>
          {t('therapist.directionDesc')}
        </p>
        <div class="seg" role="radiogroup" aria-label={t('therapist.direction')}>
          {DIRECTIONS.map((d) => (
            <button
              key={d}
              type="button"
              class="seg-btn"
              role="radio"
              aria-checked={direction === d}
              onClick={() => {
                setDirection(d);
                touch();
              }}
            >
              <span class="seg-main" style={{ fontSize: '16px' }}>
                {t(`therapist.dir_${d}`)}
              </span>
            </button>
          ))}
        </div>
        {direction === 'alternate' && (
          <div class="chips" role="radiogroup" aria-label={t('therapist.alternateEvery')} style={{ marginTop: '8px' }}>
            {ALTERNATE_MIN.map((m) => (
              <button
                key={m}
                type="button"
                class="seg-btn"
                role="radio"
                aria-checked={altMin === m}
                aria-label={t('therapist.alternateAria', { n: m })}
                onClick={() => {
                  setAltMin(m);
                  touch();
                }}
              >
                <span class="seg-main">{m}</span>
                <span class="seg-sub">{t('unit.min')}</span>
              </button>
            ))}
          </div>
        )}
      </fieldset>

      <fieldset>
        <legend style={{ fontSize: '16px', marginBottom: '6px' }}>{t('therapist.changes')}</legend>
        <div class="stack" style={{ gap: '8px' }} role="radiogroup" aria-label={t('therapist.changes')}>
          {PATIENT_CHANGES.map((c) => (
            <button
              key={c}
              type="button"
              class="opt"
              role="radio"
              aria-checked={changes === c}
              onClick={() => {
                setChanges(c);
                touch();
              }}
            >
              <span class="opt-text">
                <strong>{t(`therapist.changes_${c}`)}</strong>
                <span>{t(`therapist.changes_${c}Desc`)}</span>
              </span>
              <span class="opt-check">{changes === c && <Icon name="check" />}</span>
            </button>
          ))}
        </div>
      </fieldset>

      <div class="field">
        <span id="limit-label" style={{ fontWeight: 650 }}>
          {t('therapist.comfortLimit')}
        </span>
        <span class="muted small">{t('therapist.comfortLimitDesc')}</span>
        <Stepper
          labelledBy="limit-label"
          value={limit}
          min={COMFORT_LIMIT_MIN}
          max={COMFORT_LIMIT_MAX}
          unit={t('therapist.comfortLimitUnitLow')}
          onChange={(v) => {
            setLimit(v);
            touch();
          }}
        />
      </div>

      <fieldset>
        <legend style={{ fontSize: '16px', marginBottom: '6px' }}>{t('therapist.days')}</legend>
        <div class="chips days" role="group" aria-label={t('therapist.days')}>
          {days.map((on, i) => (
            <button
              key={i}
              type="button"
              class="seg-btn"
              aria-pressed={on}
              disabled={on && days.filter(Boolean).length === 1}
              onClick={() => {
                const next = [...days] as ExerciseDays;
                next[i] = !on;
                setDays(next);
                touch();
              }}
            >
              <span class="seg-main">{weekdayShort(i)}</span>
            </button>
          ))}
        </div>
        <p class="muted small" style={{ margin: '6px 0 0' }}>
          {t('therapist.daysDesc')}
        </p>
      </fieldset>

      <div class="field">
        <div class="row-between">
          <span id="prog-label" style={{ fontWeight: 650 }}>
            {t('therapist.progression')}
          </span>
          <Switch
            checked={prog.enabled}
            label={t('therapist.progression')}
            onChange={(enabled) => {
              setProg({ ...prog, enabled });
              touch();
            }}
          />
        </div>
        <span class="muted small">{t('therapist.progressionDesc', { n: PROGRESSION_MIN_SESSIONS })}</span>
      </div>
      {prog.enabled && (
        <div class="stack" style={{ gap: '12px' }}>
          <fieldset>
            <legend style={{ fontSize: '16px', marginBottom: '6px' }}>{t('therapist.progEvery')}</legend>
            <div class="seg" role="radiogroup" aria-label={t('therapist.progEvery')}>
              {PROGRESSION_EVERY.map((d) => (
                <button
                  key={d}
                  type="button"
                  class="seg-btn"
                  role="radio"
                  aria-checked={prog.everyDays === d}
                  onClick={() => {
                    setProg({ ...prog, everyDays: d });
                    touch();
                  }}
                >
                  <span class="seg-main">{d}</span>
                  <span class="seg-sub">{t('therapist.progDays')}</span>
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend style={{ fontSize: '16px', marginBottom: '6px' }}>{t('therapist.progIncrease')}</legend>
            <div class="seg" role="radiogroup" aria-label={t('therapist.progIncrease')}>
              {(['duration', 'level'] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  class="seg-btn"
                  role="radio"
                  aria-checked={prog.increase === k}
                  onClick={() => {
                    setProg({ ...prog, increase: k });
                    touch();
                  }}
                >
                  <span class="seg-main" style={{ fontSize: '17px' }}>
                    {t(`therapist.prog_${k}`)}
                  </span>
                  <span class="seg-sub">{t(`therapist.prog_${k}Desc`)}</span>
                </button>
              ))}
            </div>
          </fieldset>
          <div class="field">
            <span id="gate-label" style={{ fontWeight: 650 }}>
              {t('therapist.progGate')}
            </span>
            <Stepper
              labelledBy="gate-label"
              value={prog.comfortGate}
              min={COMFORT_GATE_MIN}
              max={COMFORT_GATE_MAX}
              unit={t('therapist.progGateUnit')}
              onChange={(comfortGate) => {
                setProg({ ...prog, comfortGate });
                touch();
              }}
            />
          </div>
        </div>
      )}

      <div class="field">
        <div class="row-between">
          <span style={{ fontWeight: 650 }}>{t('therapist.painCheck')}</span>
          <Switch
            checked={painCheck}
            label={t('therapist.painCheck')}
            onChange={(v) => {
              setPainCheck(v);
              touch();
            }}
          />
        </div>
        <span class="muted small">{t('therapist.painCheckDesc')}</span>
      </div>
      {painCheck && (
        <div class="field">
          <span id="pain-label" style={{ fontWeight: 650 }}>
            {t('therapist.painLimit')}
          </span>
          <Stepper
            labelledBy="pain-label"
            value={painLimit}
            min={PAIN_LIMIT_MIN}
            max={PAIN_LIMIT_MAX}
            unit={t('therapist.comfortLimitUnit')}
            onChange={(v) => {
              setPainLimit(v);
              touch();
            }}
          />
        </div>
      )}

      <div class="field">
        <label for="plan-note">
          {t('therapist.note')} <span class="muted">{t('common.optional')}</span>
        </label>
        <textarea
          id="plan-note"
          class="input"
          maxLength={300}
          placeholder={t('therapist.notePlaceholder')}
          value={note}
          onInput={(e) => {
            setNote(e.currentTarget.value);
            touch();
          }}
        />
      </div>

      {saved && !dirty ? (
        <p class="saved-msg" role="status">
          <Icon name="circleCheck" />
          {t('therapist.saved')}
        </p>
      ) : (
        <div class={plan ? 'form-actions' : ''}>
          {plan && (
            <button class="btn btn-secondary" type="button" disabled={!dirty} onClick={reset}>
              {t('therapist.undo')}
            </button>
          )}
          <button class={`btn btn-primary${plan ? '' : ' btn-block btn-lg'}`} type="submit" disabled={!dirty}>
            <Icon name="save" />
            {plan ? t('therapist.save') : t('therapist.create')}
          </button>
        </div>
      )}
    </form>
  );
}

function Stepper({
  labelledBy,
  value,
  min,
  max,
  unit,
  onChange,
}: {
  labelledBy: string;
  value: number;
  min: number;
  max: number;
  unit: string;
  onChange: (v: number) => void;
}) {
  return (
    <div class="stepper" role="group" aria-labelledby={labelledBy}>
      <button type="button" aria-label={t('common.decrease')} disabled={value <= min} onClick={() => onChange(value - 1)}>
        <Icon name="minus" />
      </button>
      <output aria-live="polite">
        {value}
        <small>{unit}</small>
      </output>
      <button type="button" aria-label={t('common.increase')} disabled={value >= max} onClick={() => onChange(value + 1)}>
        <Icon name="plus" />
      </button>
    </div>
  );
}

/** Prescribed sets: how many, exercise time per set, rest between sets (motor stopped). */
function SetsEditor({ sets, onChange }: { sets: SetsConfig; onChange: (s: SetsConfig) => void }) {
  return (
    <div class="stack" style={{ gap: '12px' }}>
      <div class="field">
        <span id="sets-count-label" style={{ fontWeight: 650 }}>
          {t('therapist.setsCount')}
        </span>
        <Stepper
          labelledBy="sets-count-label"
          value={sets.count}
          min={1}
          max={SETS_COUNT_MAX}
          unit={t('therapist.setsUnit')}
          onChange={(count) => onChange({ ...sets, count })}
        />
      </div>
      <fieldset>
        <legend style={{ fontSize: '16px', marginBottom: '6px' }}>{t('therapist.setsWork')}</legend>
        <div class="chips" role="radiogroup" aria-label={t('therapist.setsWork')}>
          {SETS_WORK_MIN.map((m) => (
            <button
              key={m}
              type="button"
              class="seg-btn"
              role="radio"
              aria-checked={sets.workSec === m * 60}
              aria-label={t('setup.minutesAria', { n: m })}
              onClick={() => onChange({ ...sets, workSec: m * 60 })}
            >
              <span class="seg-main">{m}</span>
              <span class="seg-sub">{t('unit.min')}</span>
            </button>
          ))}
        </div>
      </fieldset>
      {sets.count > 1 && (
        <fieldset>
          <legend style={{ fontSize: '16px', marginBottom: '6px' }}>{t('therapist.setsRest')}</legend>
          <div class="chips" role="radiogroup" aria-label={t('therapist.setsRest')}>
            {SETS_REST_SEC.map((sec) => (
              <button
                key={sec}
                type="button"
                class="seg-btn"
                role="radio"
                aria-checked={sets.restSec === sec}
                onClick={() => onChange({ ...sets, restSec: sec })}
              >
                <span class="seg-main">{duration(sec)}</span>
              </button>
            ))}
          </div>
        </fieldset>
      )}
      <p class="muted small" style={{ margin: 0 }}>
        {t('therapist.setsTotal', { time: duration(setsTotalSec(sets)) })}
      </p>
    </div>
  );
}

function AdherenceCard({ plan, sessions }: { plan: Plan; sessions: SessionRecord[] }) {
  const [week] = weeklyAdherence(sessions, plan, 1);
  const today = todayProgress(sessions, plan);
  const since = addDays(Date.now(), -6);
  const avg = averageComfort(sessions, since);
  const highs = sessions.filter((s) => s.startedAt >= since && isLowComfortScore(s.comfort, plan.comfortLimit)).length; // low comfort to review
  const noData = week.pct === null;
  const pct = week.pct ?? 0;
  const status = noData
    ? t('therapist.noDataYet')
    : pct >= 80
      ? t('therapist.onTrack')
      : pct >= 50
        ? t('therapist.someMissed')
        : t('therapist.needsAttention');

  return (
    <section class="card" aria-labelledby="adh-title">
      <div class="row-between">
        <h2 id="adh-title">{t('therapist.adherence')}</h2>
        <span class={`badge ${noData ? 'neutral' : pct >= 80 ? 'ok' : 'warn'}`}>
          <Icon name={noData ? 'info' : pct >= 80 ? 'trendingUp' : 'triangleAlert'} />
          {status}
        </span>
      </div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px', flexWrap: 'wrap' }}>
        <span class="big-pct">{noData ? '–' : `${pct}%`}</span>
        <span class="muted">{t('therapist.doneOfPlanned', { done: week.done, planned: week.planned })}</span>
      </div>
      <div
        class="meter"
        role="meter"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={t('therapist.adherence')}
      >
        <div style={{ width: `${pct}%` }} />
      </div>
      <div class="mini-stats">
        <div class="mini-stat">
          <strong>
            {today.done}/{today.target}
          </strong>
          <span>{t('therapist.today')}</span>
        </div>
        <div class="mini-stat">
          <strong>{avg ?? '–'}</strong>
          <span>{t('therapist.avgComfort')}</span>
        </div>
        <div class={`mini-stat${highs ? ' warn' : ''}`} style={{ gridColumn: '1 / -1' }}>
          <strong>
            {highs > 0 && <Icon name="triangleAlert" />}
            {highs}
          </strong>
          <span>{t('therapist.highScores', { n: plan.comfortLimit })}</span>
        </div>
      </div>
    </section>
  );
}

/** Therapist PIN: keeps patients out of the plan editor (the locks and limits depend on it). */
function PinCard() {
  const hasPin = !!settingsStore.settings.value.therapistPin;
  return (
    <section class="card" aria-labelledby="pin-card-title">
      <div class="row-between">
        <h2 id="pin-card-title">{t('pin.cardTitle')}</h2>
        <span class={`badge ${hasPin ? 'ok' : 'warn'}`}>
          <Icon name={hasPin ? 'circleCheck' : 'triangleAlert'} />
          {hasPin ? t('pin.on') : t('pin.off')}
        </span>
      </div>
      <p class="muted small" style={{ margin: 0 }}>
        {hasPin ? t('pin.cardOn') : t('pin.cardOff')}
      </p>
      <div class="btn-pair">
        <button type="button" class="btn btn-secondary" onClick={setTherapistPin}>
          {hasPin ? t('pin.change') : t('pin.setTitle')}
        </button>
        {hasPin && (
          <button type="button" class="btn btn-ghost" onClick={() => settingsStore.update({ therapistPin: '' })}>
            {t('pin.remove')}
          </button>
        )}
      </div>
    </section>
  );
}

/** Prescription link + QR code for the patient's phone (opens the app on the machine). */
function ShareCard({ plan }: { plan: Plan }) {
  const [open, setOpen] = useState(false);
  const url = planShareUrl(plan, settingsStore.settings.value.deviceUrl);
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  let svg = '';
  if (open) {
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    svg = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  }
  return (
    <section class="card" aria-labelledby="share-title">
      <h2 id="share-title">{t('share.title')}</h2>
      <p class="muted small" style={{ margin: 0 }}>
        {t('share.lead')}
      </p>
      {open ? (
        <>
          {/* The SVG is generated locally from the link; no user HTML is inserted. */}
          <div class="qr-box" role="img" aria-label={t('share.qrAria')} dangerouslySetInnerHTML={{ __html: svg }} />
          <ol class="plain-list">
            <li>{t('share.step1')}</li>
            <li>{t('share.step2')}</li>
            <li>{t('share.step3')}</li>
          </ol>
          <label class="muted small" for="share-link">
            {t('share.linkLabel')}
          </label>
          <textarea id="share-link" class="input share-link" readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
          {canShare && (
            <button
              type="button"
              class="btn btn-secondary btn-block"
              onClick={() => void navigator.share({ title: t('share.title'), text: t('share.shareText', { name: plan.patientName }), url }).catch(() => {})}
            >
              <Icon name="link" />
              {t('share.send')}
            </button>
          )}
          <button type="button" class="btn btn-ghost btn-block" onClick={() => setOpen(false)}>
            {t('share.hide')}
          </button>
        </>
      ) : (
        <button type="button" class="btn btn-tonal btn-block" onClick={() => setOpen(true)}>
          <Icon name="clipboard" />
          {t('share.show')}
        </button>
      )}
    </section>
  );
}

function ProgressionCard() {
  const ep = activePlan.value;
  if (!ep) return null;
  const dose = ep.plan;
  const last = ep.checks.slice(-3).reverse();
  return (
    <section class="card" aria-labelledby="prog-title">
      <div class="row-between">
        <h2 id="prog-title">{t('therapist.progression')}</h2>
        <span class="badge neutral">
          <Icon name="trendingUp" />
          {t('therapist.progStep', { n: ep.steps })}
        </span>
      </div>
      <p style={{ margin: 0 }}>
        <strong>{t('therapist.progToday')}</strong> {t('level.label', { n: dose.level })} · {t('home.minEach', { n: dose.durationMin })}
        {dose.pattern === 'sets' ? ` · ${t('therapist.progSets', { n: dose.sets.count })}` : ''}
      </p>
      {ep.nextCheckAt && <p class="muted small" style={{ margin: 0 }}>{t('therapist.progNext', { date: shortDate(ep.nextCheckAt) })}</p>}
      {last.length > 0 && (
        <ul class="plain-list">
          {last.map((c) => (
            <li key={c.at}>
              <strong>{shortDate(c.at)}:</strong>{' '}
              {c.result === 'up'
                ? t('therapist.progUp', { avg: c.avgComfort ?? '–' })
                : c.result === 'too_few'
                  ? t('therapist.progTooFew', { n: c.scored, min: PROGRESSION_MIN_SESSIONS })
                  : c.result === 'comfort'
                    ? t('therapist.progComfort', { avg: c.avgComfort ?? '–', gate: dose.progression.comfortGate })
                    : t('therapist.progAtMax')}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ComfortCard({ sessions }: { sessions: SessionRecord[] }) {
  const points = comfortTrend(sessions, 10);
  return (
    <section class="card" aria-labelledby="ct-title">
      <div class="chart-head">
        <div>
          <h2 id="ct-title">{t('history.comfort')}</h2>
          <p>{t('therapist.comfortSub', { n: points.length || 10 })}</p>
        </div>
      </div>
      {points.length ? <ComfortLineChart points={points} /> : <p class="muted">{t('history.noScores')}</p>}
    </section>
  );
}

function LatestSessions({ sessions }: { sessions: SessionRecord[] }) {
  const latest = sessions.slice(-6).reverse();
  return (
    <section class="stack" style={{ gap: '8px' }} aria-labelledby="latest-title">
      <h2 id="latest-title">{t('therapist.latest')}</h2>
      {latest.length ? (
        <div class="list">
          {latest.map((s) => (
            <a class="list-item list-link" key={s.id} href={hrefFor('report', s.id)}>
              <div class="stack">
                <strong>{when(s.startedAt)}</strong>
                <span>
                  {duration(s.activeSec)} · {t('level.label', { n: s.level })} · {t('therapist.cycles', { n: s.cycles })}
                  {s.endReason === 'ended_early' ? ` · ${t('end.earlyShort')}` : s.endReason === 'estop' ? ` · ${t('end.estopShort')}` : ''}
                  {s.prePain !== null ? ` · ${t('therapist.painShort', { n: s.prePain })}` : ''}
                </span>
                {s.note && <span class="note-text">“{s.note}”</span>}
              </div>
              <ComfortChip score={s.comfort} />
            </a>
          ))}
        </div>
      ) : (
        <div class="card muted" style={{ textAlign: 'center' }}>
          {t('therapist.noSessions')}
        </div>
      )}
    </section>
  );
}
