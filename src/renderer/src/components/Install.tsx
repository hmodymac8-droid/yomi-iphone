import { useEffect, useState } from 'react'
import type { InstallApi } from '../../../web/install'
import { t } from '../i18n'

/** Set by the web version (src/web/main.ts). */
const api = (globalThis as { yomiInstall?: InstallApi }).yomiInstall

/** "Yomi on your home screen", in the website's Settings. */
export function InstallSetting(): React.JSX.Element | null {
  const [state, setState] = useState(() => api?.state() ?? 'done')
  useEffect(() => api?.onState(() => setState(api.state())), [])
  if (!api || state === 'done') return null
  return (
    <section className="setting">
      <div className="settext">
        <h2>{t('Yomi on your home screen')}</h2>
        <p>
          {t('Put Yomi on your phone or computer. It opens like an app, with nothing to download.')}
        </p>
        {state === 'menu' && (
          <p>
            {api.apple
              ? t('In Safari, press the Share button, then "Add to Home Screen".')
              : t(
                  'Open your browser\'s menu and look for "Install" or "Add to Home screen". Some browsers don\'t have it: Chrome and Edge do.'
                )}
          </p>
        )}
        <p className="sub">
          {t(
            'The installed Yomi can start empty, as some phones keep it apart from the browser. Sign in to your account in both, and your follows and your place are there. Chapters saved for reading offline stay where you saved them, so save them in the installed one.'
          )}
        </p>
      </div>
      {state === 'button' && (
        <button className="mini" onClick={() => void api.install()}>
          {t('Install Yomi')}
        </button>
      )}
    </section>
  )
}
