import { computed } from '@preact/signals';
import { effectivePlan, type EffectivePlan } from '../session/progression';
import { planStore } from './plan';
import { sessionStore } from './sessions';

/**
 * The therapist's plan with today's dose after automatic step-ups (Wave 8). Patient screens use
 * this; the therapist edits the base plan in planStore. Recomputed whenever the plan or the
 * session history changes.
 */
export const activePlan = computed<EffectivePlan | null>(() => {
  const base = planStore.plan.value;
  return base ? effectivePlan(base, sessionStore.sessions.value) : null;
});

/** Today's prescription for patient screens (null without a plan). */
export const todaysPlan = () => activePlan.value?.plan ?? null;
