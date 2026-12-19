import { t } from '../i18n';
import { periodSummary, painTrend, comfortTrend } from '../progress/stats';
import { hrefFor, routeParam } from '../router';
import { activePlan } from '../store/activePlan';
import { comfortLimit, planStore } from '../store/plan';
import { sessionStore } from '../store/sessions';
import { ComfortLineChart, PainLineChart } from '../ui/charts';
import { Icon } from '../ui/Icon';
import { duration, fullDate, shortDate, time } from '../ui/format';
import { levelName, patternLabel } from '../ui/session-bits';

/** Printable progress summary for the last 7 or 30 days, to print, save as PDF or send to the therapist. */
export function Summary() {
  const days = routeParam.value === '30' ? 30 : 7;
  const plan = planStore.plan.value;
  const dose = activePlan.value?.plan ?? plan;
  const all = sessionStore.sessions.value;
  const now = Date.now();
  const painLimit = plan?.painLimit ?? 7;
  const sum = periodSummary(all, plan, days, now, { comfort: comfortLimit(), pain: painLimit });
  const comfort = comfortTrend(sum.sessions, 30);
  const pain = painTrend(sum.sessions, 30);
  const checks = (activePlan.value?.checks ?? []).filter((c) => c.at >= sum.from);

  const shareText = t('summary.shareText', {
    name: plan?.patientName ?? '–',
    from: shortDate(sum.from),
    to: shortDate(sum.to),
    done: sum.done,
    planned: sum.planned,
    pct: sum.pct ?? '–',
    min: sum.minutes,
    comfort: sum.avgComfort ?? '–',
    pain: sum.avgPain ?? '–',
  });
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  return (
    <section class="screen" aria-labelledby="summary-title">
      <div class="row-between no-print">
        <a class="link" href={hrefFor('history')}>
          <Icon name="chevronRight" size={18} class="flip" />
          {t('report.back')}
        </a>
        <button type="button" class="btn btn-primary" onClick={() => window.print()}>
          <Icon name="printer" />
          {t('report.print')}
        </button>
      </div>
      <div class="seg no-print" role="radiogroup" aria-label={t('history.range')}>
        {[7, 30].map((d) => (
          <a key={d} class="seg-btn" role="radio" aria-checked={days === d} href={hrefFor('summary', String(d))}>
            <span class="seg-main" style={{ fontSize: '17px' }}>
              {d === 7 ? t('history.last7') : t('history.last30')}
            </span>
          </a>
        ))}
      </div>
      {canShare ? (
        <button
          type="button"
          class="btn btn-secondary btn-block no-print"
          onClick={() => void navigator.share({ title: t('summary.title'), text: shareText }).catch(() => {})}
        >
          <Icon name="link" />
          {t('summary.share')}
        </button>
      ) : (
        <details class="no-print">
          <summary class="muted small">{t('summary.copyText')}</summary>
          <textarea class="input share-link" readOnly value={shareText} onFocus={(e) => e.currentTarget.select()} />
        </details>
      )}
      <p class="muted small no-print">{t('report.printHint')}</p>

      <article class="card report">
        <header class="report-head">
          <div class="logo">
            <span class="logo-mark">
              <Icon name="activity" />
            </span>
            <span class="logo-word">
              MOTION<span>-X</span>
            </span>
          </div>
          <div class="report-title-block">
            <h1 id="summary-title">{t('summary.title')}</h1>
            <span class="muted small">
              {t('summary.period', { from: fullDate(sum.from), to: fullDate(sum.to) })} · {t('report.generated', { date: fullDate(now) })}
            </span>
          </div>
        </header>

        <p class="report-notice">
          <Icon name="info" />
          {t('report.disclaimer')}
        </p>

        <div class="report-grid">
          <section class="report-section">
            <h2>{t('report.patient')}</h2>
            <p class="report-patient">{plan?.patientName ?? '—'}</p>
            <dl class="report-dl">
              <div>
                <dt>{t('summary.sessions')}</dt>
                <dd>{plan ? t('summary.doneOf', { done: sum.done, planned: sum.planned, pct: sum.pct ?? '–' }) : sum.sessions.length}</dd>
              </div>
              <div>
                <dt>{t('summary.minutes')}</dt>
                <dd>{t('history.totalMin', { n: sum.minutes })}</dd>
              </div>
              <div>
                <dt>{t('summary.avgComfort')}</dt>
                <dd>
                  {sum.avgComfort ?? '–'}
                  {sum.highComfort > 0 && ` · ${t('summary.atOrAbove', { n: sum.highComfort, level: comfortLimit() })}`}
                </dd>
              </div>
              {sum.avgPain !== null && (
                <div>
                  <dt>{t('summary.avgPain')}</dt>
                  <dd>
                    {sum.avgPain}
                    {sum.highPain > 0 && ` · ${t('summary.atOrAbove', { n: sum.highPain, level: painLimit })}`}
                  </dd>
                </div>
              )}
              {dose && (
                <div>
                  <dt>{t('summary.currentPlan')}</dt>
                  <dd>
                    {t('report.planLine', { level: dose.level, min: dose.durationMin })} · {patternLabel(dose.pattern)}
                  </dd>
                </div>
              )}
              {checks.length > 0 && (
                <div>
                  <dt>{t('therapist.progression')}</dt>
                  <dd>{t('summary.steps', { n: checks.filter((c) => c.result === 'up').length, of: checks.length })}</dd>
                </div>
              )}
            </dl>
          </section>
          <section class="report-section">
            <h2>{t('history.comfort')}</h2>
            {comfort.length ? <ComfortLineChart points={comfort} /> : <p class="muted">{t('history.noScores')}</p>}
            {pain.length > 0 && (
              <>
                <h2 style={{ marginTop: '12px' }}>{t('history.pain')}</h2>
                <PainLineChart points={pain} limit={painLimit} />
              </>
            )}
          </section>
        </div>

        <section class="report-section">
          <h2>{t('history.all')}</h2>
          {sum.sessions.length ? (
            <table class="summary-table">
              <thead>
                <tr>
                  <th>{t('report.dateTime')}</th>
                  <th>{t('report.duration')}</th>
                  <th>{t('device.speedLevel')}</th>
                  <th>{t('report.comfort')}</th>
                  <th>{t('report.prePain')}</th>
                </tr>
              </thead>
              <tbody>
                {[...sum.sessions].reverse().map((s) => (
                  <tr key={s.id}>
                    <td>
                      {shortDate(s.startedAt)}, {time(s.startedAt)}
                    </td>
                    <td>{duration(s.activeSec)}</td>
                    <td>
                      {s.level} · {levelName(s.level)}
                    </td>
                    <td>{s.comfort ?? '–'}</td>
                    <td>{s.prePain ?? '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p class="muted">{t('therapist.noSessions')}</p>
          )}
        </section>

        <footer class="report-foot">
          <div class="sign">
            <span>{t('report.reviewedBy')}</span>
            <span class="sign-line" />
          </div>
          <p class="muted small">
            {t('report.footer', { v: __APP_VERSION__ })} {t('notice')}
          </p>
        </footer>
      </article>
    </section>
  );
}
