import { t } from '../i18n';
import { setsTotalSec } from '../session/patterns';
import type { Plan, PlanInput } from '../store/plan';
import { duration } from './format';
import { levelName, patternLabel } from './session-bits';

/** Read-only list of a prescription's settings (import preview). */
export function PlanSummary({ plan }: { plan: PlanInput & Pick<Plan, 'sets' | 'pattern'> }) {
  const rows: [string, string][] = [
    [t('therapist.name'), plan.patientName],
    [t('device.speedLevel'), `${plan.level} · ${levelName(plan.level)}`],
    [t('setup.pattern'), patternLabel(plan.pattern)],
    plan.pattern === 'sets'
      ? [
          t('therapist.setsCount'),
          t('setup.setsSummary', {
            count: plan.sets.count,
            work: duration(plan.sets.workSec),
            rest: duration(plan.sets.restSec),
          }) + ` · ${duration(setsTotalSec(plan.sets))}`,
        ]
      : [t('therapist.duration'), t('home.minEach', { n: plan.durationMin })],
    [t('therapist.perDay'), String(plan.sessionsPerDay)],
  ];
  if (plan.maxLevel) rows.push([t('therapist.maxLevel'), `${plan.maxLevel} · ${levelName(plan.maxLevel)}`]);
  if (plan.changes) rows.push([t('therapist.changes'), t(`therapist.changes_${plan.changes}`)]);
  if (plan.comfortLimit) rows.push([t('therapist.comfortLimit'), t('therapist.comfortLimitValue', { n: plan.comfortLimit })]);
  if (plan.direction) rows.push([t('therapist.direction'), t(`therapist.dir_${plan.direction}`)]);
  if (plan.progression) rows.push([t('therapist.progression'), plan.progression.enabled ? t('common.on') : t('common.off')]);
  if (plan.painCheck !== undefined) rows.push([t('therapist.painCheck'), plan.painCheck ? t('common.on') : t('common.off')]);
  return (
    <dl class="report-dl">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}
