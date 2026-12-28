import { useRef, useState } from 'react'
import { useT, Row, Section, Switch, NumberField, Button, ConfirmButton } from '../../shared/ui'
import { DownloadIcon, UploadIcon } from '../../shared/icons'
import { useSettingsStore } from '../store'

const IMPORTABLE_KEYS = [
  'locale',
  'theme',
  'launchAtLogin',
  'shortcut',
  'appendShortcut',
  'selectionMode',
  'clipboardFallback',
  'hideOnBlur',
  'windowWidth',
  'maxWindowHeight',
  'popupFontSize',
  'providers',
  'activeProviderId',
  'activeModelId',
  'reasoningLevel',
  'temperature',
  'maxTokens',
  'showReasoning',
  'requestTimeoutSec',
  'prompts',
  'activePromptId',
  'historyEnabled',
  'historyLimit'
] as const

export function GeneralSection(): React.JSX.Element {
  const t = useT()
  const config = useSettingsStore((s) => s.config)!
  const patch = useSettingsStore((s) => s.patch)
  const [clearStatus, setClearStatus] = useState<'cleared' | 'failed' | null>(null)
  const [importNote, setImportNote] = useState<{ ok: boolean; text: string } | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const clearHistory = async (): Promise<void> => {
    try {
      await window.api.history.clear()
      setClearStatus('cleared')
      window.setTimeout(() => setClearStatus(null), 1600)
    } catch {
      setClearStatus('failed')
    }
  }

  const exportConfig = (): void => {
    const clean = {
      ...config,
      providers: config.providers.map(({ hasKey: _h, keyHint: _k, customHeaders: _headers, ...rest }) => rest)
    } as Record<string, unknown>
    delete clean.security
    delete clean.allowPlaintextSecrets
    const blob = new Blob([JSON.stringify(clean, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `askthis-config-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const importConfig = async (file: File | undefined): Promise<void> => {
    if (!file) return
    try {
      const parsed = JSON.parse(await file.text()) as Record<string, unknown>
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('invalid')
      }
      const nextPatch: Record<string, unknown> = {}
      for (const k of IMPORTABLE_KEYS) {
        if (Object.hasOwn(parsed, k)) nextPatch[k] = parsed[k]
      }
      if (!Object.keys(nextPatch).length) throw new Error('empty')
      if (Object.hasOwn(nextPatch, 'providers')) {
        const list = nextPatch.providers
        if (!Array.isArray(list) || !list.every((p) =>
          p && typeof p === 'object' && !Array.isArray(p) &&
          typeof (p as Record<string, unknown>).id === 'string' &&
          ((p as Record<string, unknown>).id as string).trim() !== '' &&
          typeof (p as Record<string, unknown>).baseUrl === 'string'
        )) throw new Error('invalid')
      }
      if (Object.hasOwn(nextPatch, 'prompts')) {
        const list = nextPatch.prompts
        if (!Array.isArray(list) || !list.every((p) =>
          p && typeof p === 'object' && !Array.isArray(p) &&
          typeof (p as Record<string, unknown>).id === 'string' &&
          ((p as Record<string, unknown>).id as string).trim() !== '' &&
          typeof (p as Record<string, unknown>).name === 'string' &&
          typeof (p as Record<string, unknown>).system === 'string' &&
          typeof (p as Record<string, unknown>).template === 'string'
        )) throw new Error('invalid')
      }
      nextPatch.version = parsed.version ?? 1
      await patch(nextPatch)
      setImportNote({ ok: true, text: t('config.importSuccess') })
    } catch {
      setImportNote({ ok: false, text: t('config.importInvalid') })
    }
  }

  return (
    <>
      <Section>
        <Row label={t('general.launchAtLogin')}>
          <Switch label={t('general.launchAtLogin')} checked={config.launchAtLogin} onChange={() => void patch((latest) => ({ launchAtLogin: !latest.launchAtLogin }))} />
        </Row>
        <Row label={t('general.language')} htmlFor="language">
          <select
            id="language"
            className="at-select"
            style={{ width: 176 }}
            value={config.locale}
            onChange={(e) => void patch({ locale: e.target.value })}
          >
            <option value="system">{t('general.language.system')}</option>
            <option value="zh-CN">简体中文</option>
            <option value="en-US">English</option>
          </select>
        </Row>
        <Row label={t('general.theme')} htmlFor="theme">
          <select
            id="theme"
            className="at-select"
            style={{ width: 176 }}
            value={config.theme}
            onChange={(e) => void patch({ theme: e.target.value })}
          >
            <option value="system">{t('general.theme.system')}</option>
            <option value="light">{t('general.theme.light')}</option>
            <option value="dark">{t('general.theme.dark')}</option>
          </select>
        </Row>
      </Section>

      <Section title={t('general.section.capture')}>
        <Row label={t('general.selectionMode')} desc={t('general.selectionMode.desc')} htmlFor="selection-mode">
          <select
            id="selection-mode"
            className="at-select"
            style={{ width: 176 }}
            value={config.selectionMode}
            onChange={(e) => void patch({ selectionMode: e.target.value })}
          >
            <option value="auto">{t('general.selectionMode.auto')}</option>
            <option value="clipboard">{t('general.selectionMode.clipboard')}</option>
            <option value="manual">{t('general.selectionMode.manual')}</option>
          </select>
        </Row>
        {config.selectionMode === 'auto' ? (
          <Row label={t('general.clipboardFallback')} desc={t('general.clipboardFallback.desc')}>
            <Switch
              label={t('general.clipboardFallback')}
              checked={config.clipboardFallback}
              onChange={(v) => void patch({ clipboardFallback: v })}
            />
          </Row>
        ) : null}
        <Row label={t('general.hideOnBlur')} desc={t('general.hideOnBlur.desc')}>
          <Switch label={t('general.hideOnBlur')} checked={config.hideOnBlur} onChange={() => void patch((latest) => ({ hideOnBlur: !latest.hideOnBlur }))} />
        </Row>
        <details className="form-advanced">
          <summary className="form-advanced__summary">{t('models.options')}</summary>
          <Row label={t('general.windowWidth')} htmlFor="window-width">
            <NumberField
              id="window-width"
              value={config.windowWidth}
              min={320}
              max={720}
              suffix={t('general.pixels')}
              onCommit={(v) => patch({ windowWidth: v })}
            />
          </Row>
          <Row label={t('general.maxWindowHeight')} htmlFor="max-window-height">
            <NumberField
              id="max-window-height"
              value={config.maxWindowHeight}
              min={200}
              max={900}
              suffix={t('general.pixels')}
              onCommit={(v) => patch({ maxWindowHeight: v })}
            />
          </Row>
        </details>
      </Section>

      <Section title={t('general.history')}>
        <Row label={t('general.history.enabled')}>
          <Switch label={t('general.history.enabled')} checked={config.historyEnabled} onChange={() => void patch((latest) => ({ historyEnabled: !latest.historyEnabled }))} />
        </Row>
        <details className="form-advanced">
          <summary className="form-advanced__summary">{t('general.history.limit')}</summary>
          <Row label={t('general.history.limit')} htmlFor="history-limit">
            <NumberField
              id="history-limit"
              value={config.historyLimit}
              min={0}
              max={500}
              onCommit={(v) => patch({ historyLimit: v })}
            />
          </Row>
        </details>
        <Row label={t('general.history.clear')}>
          <ConfirmButton
            label={clearStatus === 'cleared' ? t('general.history.cleared') : t('common.delete')}
            disabled={clearStatus === 'cleared'}
            confirmLabel={t('common.confirmDelete')}
            cancelLabel={t('common.cancel')}
            onConfirm={clearHistory}
          />
        </Row>
        {clearStatus === 'failed' ? <div className="banner" role="alert">{t('history.clearFailed')}</div> : null}
      </Section>

      <Section>
        <Row label={t('config.section')} desc={importNote ? importNote.text : undefined}>
          <div className="form-actions">
            <Button size="sm" onClick={exportConfig}>
              <DownloadIcon size={12} />
              <span>{t('common.export')}</span>
            </Button>
            <Button size="sm" onClick={() => fileInputRef.current?.click()}>
              <UploadIcon size={12} />
              <span>{t('common.import')}</span>
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                void importConfig(file)
              }}
            />
          </div>
        </Row>
      </Section>
    </>
  )
}
