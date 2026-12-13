import { useEffect, useRef, useState } from 'react'
import { LOCAL_PROVIDER_URL } from '@shared/presets'
import type { UiLocale } from '@shared/i18n'
import { resolveLocale } from '@shared/i18n'
import { LocaleProvider, useT } from '../shared/ui'
import {
  SlidersIcon,
  KeyIcon,
  MessageIcon,
  ClockIcon,
  CommandIcon,
  InfoIcon,
  LogoIcon
} from '../shared/icons'
import { useSettingsStore } from './store'
import { GeneralSection } from './sections/General'
import { ProvidersSection } from './sections/Providers'
import { PromptsSection } from './sections/Prompts'
import { HistorySection } from './sections/History'
import { InteractionSection } from './sections/Interaction'
import { AboutSection } from './sections/About'

type TabId = 'general' | 'providers' | 'prompts' | 'history' | 'interaction' | 'about'

const TABS: { id: TabId; labelKey: string; icon: React.JSX.Element }[] = [
  { id: 'general', labelKey: 'nav.general', icon: <SlidersIcon size={15} /> },
  { id: 'providers', labelKey: 'nav.providers', icon: <KeyIcon size={15} /> },
  { id: 'prompts', labelKey: 'nav.prompts', icon: <MessageIcon size={15} /> },
  { id: 'history', labelKey: 'nav.history', icon: <ClockIcon size={15} /> },
  { id: 'interaction', labelKey: 'nav.interaction', icon: <CommandIcon size={15} /> },
  { id: 'about', labelKey: 'nav.about', icon: <InfoIcon size={15} /> }
]

export function App(): React.JSX.Element {
  const config = useSettingsStore((s) => s.config)
  const [tab, setTab] = useState<TabId>('general')
  const initializedTab = useRef(false)
  const [locale, setLocale] = useState<UiLocale>(() =>
    resolveLocale('system', typeof navigator !== 'undefined' ? navigator.language : 'zh-CN')
  )

  useEffect(() => {
    void useSettingsStore.getState().load()
    document.body.classList.toggle('is-mac', navigator.platform.toLowerCase().includes('mac'))
    const un = window.api.config.onChanged((cfg) => {
      useSettingsStore.getState().receive(cfg)
    })
    // Closing a window can skip React's onBlur, including for a focused prompt.
    const commitField = (): void => {
      document.activeElement?.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    }
    window.addEventListener('beforeunload', commitField)
    return () => {
      window.removeEventListener('beforeunload', commitField)
      un()
    }
  }, [])

  useEffect(() => {
    if (!config) return
    setLocale(resolveLocale(config.locale, navigator.language))
    if (!initializedTab.current) {
      initializedTab.current = true
      const hasUsable = config.providers.some(
        (p) => p.hasKey || LOCAL_PROVIDER_URL.test(p.baseUrl)
      )
      if (!hasUsable) setTab('providers')
    }
  }, [config])

  return (
    <LocaleProvider locale={locale}>
      <Shell tab={tab} setTab={setTab} />
    </LocaleProvider>
  )
}

function Shell({
  tab,
  setTab
}: {
  tab: TabId
  setTab: (t: TabId) => void
}): React.JSX.Element {
  const t = useT()
  const config = useSettingsStore((s) => s.config)
  const saveFailed = useSettingsStore((s) => s.saveFailed)

  if (!config) {
    return <div className="loading-screen" />
  }

  return (
    <div className="settings-root">
      <div className="settings-dragbar" aria-hidden="true" />
      <aside className="sidebar">
        <div className="sidebar__title">{t('settings.title')}</div>
        <nav className="sidebar__nav">
          {TABS.map((item) => (
            <button
              key={item.id}
              data-tab={item.id}
              className={`sidebar__item${tab === item.id ? ' sidebar__item--active' : ''}`}
              onClick={() => setTab(item.id)}
            >
              {item.icon}
              <span>{t(item.labelKey)}</span>
            </button>
          ))}
        </nav>
        {saveFailed ? <div className="sidebar__error" role="alert">{t('settings.saveFailed')}</div> : null}
        <div className="sidebar__foot">
          <LogoIcon size={12} />
          <span>AskThis</span>
        </div>
      </aside>
      <main className="content" key={tab}>
        {tab === 'general' ? <GeneralSection /> : null}
        {tab === 'providers' ? <ProvidersSection /> : null}
        {tab === 'prompts' ? <PromptsSection /> : null}
        {tab === 'history' ? <HistorySection /> : null}
        {tab === 'interaction' ? <InteractionSection /> : null}
        {tab === 'about' ? <AboutSection /> : null}
      </main>
    </div>
  )
}
