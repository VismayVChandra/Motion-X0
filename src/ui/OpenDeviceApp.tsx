import { deviceAppUrl, isServedByDevice } from '../device/url';
import { t } from '../i18n';
import { settingsStore } from '../store/settings';
import { Icon } from './Icon';

/**
 * One-tap link to the app served by the machine (http://192.168.4.1/). Hidden when this page
 * already comes from the device. Opening it is a plain navigation, so it also works from the
 * HTTPS (Vercel) build, where the browser blocks the device's WebSocket.
 */
export function OpenDeviceApp() {
  const wsUrl = settingsStore.settings.value.deviceUrl;
  const href = deviceAppUrl(wsUrl);
  if (!href || isServedByDevice(wsUrl)) return null;
  return (
    <div class="stack" style={{ gap: '6px' }}>
      <a class="btn btn-secondary btn-block" href={href} rel="noopener">
        <Icon name="router" />
        {t('connect.openDeviceApp', { url: href.replace(/\/$/, '') })}
      </a>
      <span class="muted small">{t('connect.openDeviceAppHint')}</span>
    </div>
  );
}
