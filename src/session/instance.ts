import { effect, signal, untracked } from '@preact/signals';
import { device } from '../device/instance';
import { navigate } from '../router';
import { activePlan } from '../store/activePlan';
import { sessionStore } from '../store/sessions';
import { SessionRunner } from './runner';
import { machineLimitsFor, prescribedChoice, type SetupChoice } from './prescription';

/** Id of the session just finished, for the comfort check screen. */
export const lastSessionId = signal<string | null>(null);

/** Session setup choices, remembered while the app is open. */
export const setupChoice = signal<SetupChoice>({
  minutes: 10,
  level: 1,
  pattern: 'warmup',
  direction: 'forward',
});

/** App-wide session runner. Every finished session is saved immediately, then the comfort check opens. */
export const runner = new SessionRunner(device, (result) => {
  const record = sessionStore.add(result);
  lastSessionId.value = record.id;
  navigate('done');
});

let started = false;
export function startSessions(): void {
  if (started) return;
  started = true;

  // Whenever the therapist's plan is set or changed, preselect it in session setup.
  effect(() => {
    const plan = activePlan.value?.plan;
    if (!plan) return;
    untracked(() => {
      setupChoice.value = prescribedChoice(plan);
    });
  });

  // Keep the machine's stored limits in step with today's plan (sent again on every reconnect).
  effect(() => {
    const limits = machineLimitsFor(activePlan.value?.plan ?? null);
    untracked(() => device.setLimits(limits));
  });

  // Closing or reloading mid-session still saves what was done.
  window.addEventListener('pagehide', () => runner.end());
}
