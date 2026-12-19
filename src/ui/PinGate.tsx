import { signal } from '@preact/signals';
import { useState } from 'preact/hooks';
import { t } from '../i18n';
import { hashPin, isValidPin, settingsStore } from '../store/settings';
import { Icon } from './Icon';

type PinMode = 'enter' | 'set';
const request = signal<PinMode | null>(null);

/** Switch to the therapist view, asking for the PIN first when one is set. */
export function openTherapistView(): void {
  if (settingsStore.settings.peek().therapistPin) request.value = 'enter';
  else settingsStore.update({ role: 'therapist' });
}

/** Therapist view: set or change the PIN. */
export function setTherapistPin(): void {
  request.value = 'set';
}

/** Modal for entering or setting the therapist PIN. Rendered once by the app shell. */
export function PinGate() {
  const mode = request.value;
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  if (!mode) return null;

  const close = () => {
    request.value = null;
    setPin('');
    setError(null);
  };
  const submit = (e: Event) => {
    e.preventDefault();
    if (!isValidPin(pin)) {
      setError(t('pin.invalid'));
      return;
    }
    if (mode === 'enter') {
      if (hashPin(pin) !== settingsStore.settings.peek().therapistPin) {
        setError(t('pin.wrong'));
        setPin('');
        return;
      }
      settingsStore.update({ role: 'therapist' });
    } else {
      settingsStore.update({ therapistPin: hashPin(pin) });
    }
    close();
  };

  return (
    <div class="modal-backdrop" role="presentation" onClick={(e) => e.target === e.currentTarget && close()}>
      <div class="modal card" role="dialog" aria-modal="true" aria-labelledby="pin-title">
        <form class="stack" style={{ gap: '12px' }} onSubmit={submit}>
          <h2 id="pin-title">
            <Icon name="stethoscope" /> {mode === 'enter' ? t('pin.enterTitle') : t('pin.setTitle')}
          </h2>
          <p class="muted small" style={{ margin: 0 }}>
            {mode === 'enter' ? t('pin.enterText') : t('pin.setText')}
          </p>
          <input
            class="input pin-input"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            maxLength={6}
            aria-label={t('pin.label')}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'pin-err' : undefined}
            value={pin}
            autoFocus // a modal opened by the user's own tap
            onInput={(e) => {
              setPin(e.currentTarget.value.replace(/\D/g, '').slice(0, 6));
              setError(null);
            }}
          />
          {error && (
            <span id="pin-err" class="field-error" role="alert">
              {error}
            </span>
          )}
          <div class="form-actions">
            <button type="button" class="btn btn-secondary" onClick={close}>
              {t('common.cancel')}
            </button>
            <button type="submit" class="btn btn-primary">
              {mode === 'enter' ? t('pin.open') : t('pin.save')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
