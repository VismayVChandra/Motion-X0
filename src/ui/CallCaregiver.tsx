import { t } from '../i18n';
import { settingsStore } from '../store/settings';
import { Icon } from './Icon';

/** One tap to call the caregiver (opens the phone's dialler). Hidden until a number is saved in Settings. */
export function CallCaregiver({ big = false }: { big?: boolean }) {
  const { caregiverName, caregiverPhone } = settingsStore.settings.value;
  if (!caregiverPhone) return null;
  const tel = caregiverPhone.replace(/[\s-]/g, '');
  return (
    <a class={big ? 'huge call' : 'btn btn-secondary btn-lg btn-block call-btn'} href={`tel:${tel}`}>
      <Icon name="phone" />
      {caregiverName ? t('caregiver.callName', { name: caregiverName }) : t('caregiver.call')}
    </a>
  );
}
