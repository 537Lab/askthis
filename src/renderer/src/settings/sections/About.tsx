import { useEffect, useRef, useState } from 'react'
import type { PlatformInfo, UpdateCheckResult } from '@shared/types'
import { GITHUB_URL, RELEASES_URL } from '@shared/constants'
import { useT, Section, Row, Button } from '../../shared/ui'
import { LogoIcon, CopyIcon, CheckIcon } from '../../shared/icons'
import { useSettingsStore } from '../store'

export function AboutSection(): React.JSX.Element {
  const t = useT()
  const config = useSettingsStore((s) => s.config)
  const [info, setInfo] = useState<PlatformInfo | null>(null)
  const [copied, setCopied] = useState(false)

  const [update, setUpdate] = useState<UpdateCheckResult | { status: 'checking' | 'error' } | null>(null)
  const mounted = useRef(false)

  useEffect(() => {
    mounted.current = true
    void window.api.app.platformInfo().then((result) => {
      if (mounted.current) setInfo(result)
    })
    return () => {
      mounted.current = false
    }
  }, [])

  const checkUpdates = async (): Promise<void> => {
    setUpdate({ status: 'checking' })
    try {
      const result = await window.api.app.checkUpdates()
      if (mounted.current) setUpdate(result)
    } catch (error) {
      console.warn('[settings] update check failed:', error)
      if (mounted.current) setUpdate({ status: 'error' })
    }
  }

  const copyDiagnostics = async (): Promise<void> => {
    const activeProvider = config?.providers.find((p) => p.id === config.activeProviderId)
    const lines = [
      `AskThis: ${info?.appVersion ?? 'unknown'}`,
      `Electron: ${info?.electronVersion ?? 'unknown'}`,
      `OS: ${info ? `${info.osVersion} (${info.arch}, ${info.platform})` : 'unknown'}`,
      `Locale: ${config?.locale ?? 'unknown'}`,
      `Theme: ${config?.theme ?? 'unknown'}`,
      `SelectionMode: ${config?.selectionMode ?? 'unknown'} (clipboardFallback=${String(config?.clipboardFallback)})`,
      `Provider: ${activeProvider ? `${activeProvider.name} (${activeProvider.kind})` : 'none'}`,
      `Model: ${config?.activeModelId || 'none'} (reasoning=${config?.reasoningLevel ?? 'unknown'})`
    ]
    try {
      await navigator.clipboard.writeText(lines.join('\n'))
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    } catch (err) {
      setCopied(false)
      console.warn('[settings] failed to copy diagnostics:', err)
    }
  }

  return (
    <div className="about">
      <div className="about__hero">
        <LogoIcon size={44} />
        <div className="about__name">AskThis</div>
        <div className="about__tagline">{t('app.tagline')}</div>
      </div>

      <Section>
        <Row label={t('about.version')}>
          <span className="at-hint">{info?.appVersion ?? '—'}</span>
        </Row>
        <Row label={t('about.electron')}>
          <span className="at-hint">{info?.electronVersion ?? '—'}</span>
        </Row>
        <Row label={t('about.os')}>
          <span className="at-hint">{info ? `${info.osVersion} (${info.arch})` : '—'}</span>
        </Row>
        <Row label={t('about.license')}>
          <span className="at-hint">MITNC-1.0</span>
        </Row>
      </Section>

      <div className="about__links">
        <Button size="sm" onClick={() => window.api.app.openExternal(GITHUB_URL)}>
          {t('about.github')}
        </Button>
        <Button size="sm" onClick={copyDiagnostics}>
          {copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
          <span>{copied ? t('about.diagnosticsCopied') : t('about.copyDiagnostics')}</span>
        </Button>
        <Button size="sm" variant="primary" disabled={update?.status === 'checking'} onClick={checkUpdates}>
          {t(update?.status === 'checking' ? 'about.checkingUpdates' : 'about.checkUpdates')}
        </Button>
      </div>
      <div className="about__links at-hint" role="status">
        {update?.status === 'up-to-date' && t('about.upToDate', { version: update.currentVersion })}
        {update?.status === 'update-available' && (
          <>
            {t('about.updateAvailable', { version: update.latestVersion! })}
            <Button
              size="sm"
              variant="primary"
              onClick={() => window.api.app.openExternal(update.releaseUrl || RELEASES_URL)}
            >
              {t('about.downloadUpdate')}
            </Button>
          </>
        )}
        {update?.status === 'error' && (
          <>
            {t('about.updateCheckFailed')}
            <Button size="sm" onClick={() => window.api.app.openExternal(RELEASES_URL)}>
              GitHub Releases
            </Button>
          </>
        )}
      </div>
    </div>
  )
}
