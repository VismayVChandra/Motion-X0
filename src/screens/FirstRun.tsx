import { LANGUAGES, LOCALES } from '../i18n';
import { settingsStore } from '../store/settings';
import { Icon } from '../ui/Icon';

/** "Choose your language" in every installed language: words in the language itself. */
const PROMPT: Record<string, string> = { en: 'Choose your language', hi: 'अपनी भाषा चुनें', kn: 'ನಿಮ್ಮ ಭಾಷೆ ಆರಿಸಿ' };

/** First open on a new phone: pick the language before anything else (elderly users may never find Settings). */
export function FirstRun() {
  return (
    <main class="screen first-run" aria-labelledby="fr-title">
      <div class="logo first-run-logo" aria-hidden="true">
        <span class="logo-mark">
          <Icon name="activity" />
        </span>
        <span class="logo-word">
          MOTION<span>-X</span>
        </span>
      </div>
      <h1 id="fr-title" class="stack" style={{ gap: '4px' }}>
        {LANGUAGES.map((l) => (
          <span key={l.code} lang={l.code}>
            {PROMPT[l.code] ?? PROMPT.en}
          </span>
        ))}
      </h1>
      <div class="stack" style={{ gap: '12px' }}>
        {LANGUAGES.map((l) => (
          <button
            key={l.code}
            type="button"
            class="btn btn-secondary btn-xl btn-block"
            lang={l.code}
            onClick={() => settingsStore.update({ language: l.code, languageChosen: true })}
          >
            {LOCALES[l.code].meta.name}
          </button>
        ))}
      </div>
    </main>
  );
}
