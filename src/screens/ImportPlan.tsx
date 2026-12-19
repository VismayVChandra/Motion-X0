import { useState } from 'preact/hooks';
import { t } from '../i18n';
import { hrefFor, routeParam } from '../router';
import { planStore, type Plan } from '../store/plan';
import { decodePlanShare } from '../store/planShare';
import { Icon } from '../ui/Icon';
import { PlanSummary } from '../ui/PlanSummary';

/** Opened from a therapist's prescription link or QR code: preview, then confirm. */
export function ImportPlan() {
  const incoming = decodePlanShare(routeParam.value ?? '');
  const current = planStore.plan.value;
  const [done, setDone] = useState(false);

  if (!incoming) {
    return (
      <section class="screen" aria-labelledby="import-title">
        <h1 id="import-title">{t('share.importTitle')}</h1>
        <div class="advisory" role="alert">
          <Icon name="triangleAlert" />
          <div>
            <strong>{t('share.invalidTitle')}</strong>
            <p>{t('share.invalidText')}</p>
          </div>
        </div>
        <a class="btn btn-secondary btn-lg btn-block" href={hrefFor('home')}>
          {t('done.backHome')}
        </a>
      </section>
    );
  }

  if (done) {
    return (
      <section class="screen" aria-labelledby="import-title">
        <h1 id="import-title">{t('share.importTitle')}</h1>
        <p class="saved-msg" role="status">
          <Icon name="circleCheck" />
          {t('share.imported', { name: incoming.patientName })}
        </p>
        <a class="btn btn-primary btn-xl btn-block" href={hrefFor('home')}>
          {t('done.backHome')}
        </a>
      </section>
    );
  }

  const replacesOther = current && current.patientName !== incoming.patientName;
  return (
    <section class="screen" aria-labelledby="import-title">
      <div class="stack" style={{ gap: '6px' }}>
        <p class="eyebrow">{t('share.eyebrow')}</p>
        <h1 id="import-title">{t('share.importTitle')}</h1>
        <p class="muted">{t('share.importLead')}</p>
      </div>
      <section class="card">
        <PlanSummary plan={incoming as Plan} />
        {incoming.note && <p class="note-text">“{incoming.note}”</p>}
      </section>
      {current && (
        <div class="advisory" role="status">
          <Icon name="info" />
          <div>
            <p style={{ margin: 0 }}>
              {replacesOther ? t('share.replacesOther', { name: current.patientName }) : t('share.replaces')}
            </p>
          </div>
        </div>
      )}
      <button
        type="button"
        class="btn btn-primary btn-xl btn-block"
        onClick={() => {
          if (replacesOther) planStore.clear(); // a different patient: the plan starts today
          if (planStore.save(incoming)) setDone(true);
        }}
      >
        <Icon name="save" />
        {t('share.use')}
      </button>
      <a class="btn btn-secondary btn-lg btn-block" href={hrefFor('home')}>
        {t('common.cancel')}
      </a>
    </section>
  );
}
