import { useState } from 'preact/hooks';
import { t } from '../i18n';
import { Icon } from './Icon';

/**
 * Pain score before a session (0 = no pain, 10 = worst pain), when the therapist's plan asks
 * for it. At or above the plan's limit the session does not start: rest and contact the therapist.
 */
export function PainCheck({
  limit,
  onStart,
  onCancel,
}: {
  limit: number;
  onStart: (score: number) => void;
  onCancel: () => void;
}) {
  const [score, setScore] = useState<number | null>(null);
  const tooHigh = score !== null && score >= limit;

  return (
    <section class="stack" style={{ gap: '14px' }} aria-labelledby="pain-title">
      <div class="stack" style={{ gap: '6px' }}>
        <h2 id="pain-title">{t('pain.question')}</h2>
        <p class="muted" id="pain-help">
          {t('pain.help')}
        </p>
      </div>
      <div class="comfort-grid pain-grid" role="radiogroup" aria-label={t('pain.label')} aria-describedby="pain-help">
        {Array.from({ length: 11 }, (_, n) => {
          const hue = Math.round(145 - (n * 145) / 10);
          const sel = n === score;
          return (
            <button
              key={n}
              type="button"
              class="cbtn"
              role="radio"
              aria-checked={sel}
              aria-label={n === 0 ? t('pain.aria0') : n === 10 ? t('pain.aria10') : String(n)}
              style={{ '--h': hue }}
              onClick={() => setScore(n)}
            >
              {n}
              {sel && (
                <span class="cbtn-check">
                  <Icon name="check" />
                </span>
              )}
            </button>
          );
        })}
      </div>
      <div class="scale-labels" aria-hidden="true">
        <span>
          <Icon name="smile" />
          {t('pain.none')}
        </span>
        <span>
          {t('pain.worst')}
          <Icon name="frown" />
        </span>
      </div>

      {tooHigh && (
        <div class="advisory" role="alert">
          <Icon name="triangleAlert" />
          <div>
            <strong>{t('pain.stopTitle')}</strong>
            <p>{t('pain.stopText', { n: score as number })}</p>
          </div>
        </div>
      )}

      {!tooHigh && (
        <button
          type="button"
          class="btn btn-primary btn-xl btn-block"
          disabled={score === null}
          onClick={() => score !== null && onStart(score)}
        >
          <Icon name="play" />
          {score === null ? t('pain.choose') : t('setup.start')}
        </button>
      )}
      <button type="button" class="btn btn-secondary btn-lg btn-block" onClick={onCancel}>
        {t('pain.back')}
      </button>
    </section>
  );
}
