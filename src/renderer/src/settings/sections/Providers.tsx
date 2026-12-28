import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AccessibilityStatus, ModelInfo, ProviderConfig, ProviderKind, ProviderPreset, PublicConfig, PublicProvider, ReasoningStyle } from '@shared/types'
import { localizeError } from '@shared/i18n'
import { LOCAL_PROVIDER_URL, PROVIDER_PRESETS, providerFromPreset } from '@shared/presets'
import { formatShortcutHint } from '../../popup/staged'
import { useT, Section, Row, Button, ConfirmButton, Field, NumberField, Switch, IconButton, Spinner } from '../../shared/ui'
import { TrashIcon, RefreshIcon, ExternalIcon, EyeIcon, EyeOffIcon, SearchIcon } from '../../shared/icons'
import { useSettingsStore } from '../store'

const ONBOARDING_DISMISSED_KEY = 'askthis.onboarding.dismissed'

/* ============================== main section ============================== */

export function ProvidersSection(): React.JSX.Element {
  const t = useT()
  const config = useSettingsStore((s) => s.config)!
  const patch = useSettingsStore((s) => s.patch)
  const [editingId, setEditingId] = useState<string>(
    config.activeProviderId || config.providers[0]?.id || ''
  )
  const [adding, setAdding] = useState(false)
  const [accStatus, setAccStatus] = useState<AccessibilityStatus | null>(null)
  const [onboardingDismissed, setOnboardingDismissed] = useState<boolean>(() => {
    try {
      return typeof localStorage !== 'undefined' && localStorage.getItem(ONBOARDING_DISMISSED_KEY) === '1'
    } catch {
      return false
    }
  })
  const formModel = useRef<string | undefined>(undefined)

  const editing = config.providers.find((p) => p.id === editingId) ?? config.providers[0]
  const activeProvider = config.providers.find((p) => p.id === config.activeProviderId)
  const hasUsableProvider = config.providers.some(
    (p) => p.hasKey || LOCAL_PROVIDER_URL.test(p.baseUrl)
  )
  const isMac = typeof navigator !== 'undefined' && (navigator.platform ?? '').toLowerCase().includes('mac')

  useEffect(() => {
    if (!isMac || onboardingDismissed) return
    const refresh = (): void => {
      void window.api?.app?.accessibilityStatus?.().then(setAccStatus).catch(() => {})
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [isMac, onboardingDismissed])

  const dismissOnboarding = (): void => {
    setOnboardingDismissed(true)
    try {
      localStorage.setItem(ONBOARDING_DISMISSED_KEY, '1')
    } catch {
      // ignore storage errors in restricted environments
    }
  }

  return (
    <>
      {!onboardingDismissed ? (
        <Section title={t('onboarding.title')}>
          <div style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, opacity: hasUsableProvider ? 0.65 : 1 }}>
              <span className="at-badge">{hasUsableProvider ? '✓' : '1'}</span>
              <span>{t('onboarding.step1')}</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, opacity: activeProvider && (activeProvider.hasKey || LOCAL_PROVIDER_URL.test(activeProvider.baseUrl)) ? 0.65 : 1 }}>
              <span className="at-badge">{activeProvider && (activeProvider.hasKey || LOCAL_PROVIDER_URL.test(activeProvider.baseUrl)) ? '✓' : '2'}</span>
              <span>{t('onboarding.step2')}</span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span className="at-badge">3</span>
                <span>{t('onboarding.step3', { keys: formatShortcutHint(config.shortcut, isMac) })}</span>
              </div>
              <div
                style={{
                  marginLeft: 26,
                  padding: '8px 10px',
                  borderRadius: 8,
                  background: 'var(--bg-subtle, rgba(127,127,127,0.08))',
                  fontSize: 13,
                  userSelect: 'text',
                  cursor: 'text'
                }}
              >
                {t('onboarding.practice')}
              </div>
              <div className="at-hint" style={{ marginLeft: 26 }}>
                {t('onboarding.success')}
              </div>
            </div>
            {isMac && accStatus && !accStatus.trusted && config.selectionMode === 'auto' ? (
              <div className="banner" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <span>{t('onboarding.permission')}</span>
                <Button size="sm" onClick={() => window.api.app.promptAccessibility()}>
                  {t('accessibility.open')}
                </Button>
              </div>
            ) : null}
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Button size="sm" onClick={dismissOnboarding}>
                {t('onboarding.done')}
              </Button>
            </div>
          </div>
        </Section>
      ) : null}
      {!config.security.encryptionAvailable ? (
        <div className="banner" style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, justifyContent: 'space-between' }}>
            <span>{t('providers.security.noEncryption')}</span>
            <Switch
              label={t('providers.security.noEncryption')}
              checked={config.security.plaintextAllowed}
              onChange={(v) => void patch({ allowPlaintextSecrets: v })}
            />
          </div>
        </div>
      ) : null}

      <Section title={t('providers.section.active')}>
        <div className="active-model-row">
          <select
            className="at-select"
            style={{ flex: 1 }}
            aria-label={t('providers.section.services')}
            value={config.activeProviderId}
            onChange={(e) => {
              const pid = e.target.value
              const p = config.providers.find((x) => x.id === pid)
              setEditingId(pid)
              const preview = pid === editing?.id ? formModel.current : undefined
              void patch({ activeProviderId: pid, activeModelId: preview ?? p?.lastModelId ?? p?.models[0]?.id ?? '' })
            }}
          >
            {config.providers.length === 0 ? (
              <option value="">{t('providers.empty.message')}</option>
            ) : (
              config.providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))
            )}
          </select>
          <select
            className="at-select"
            style={{ flex: 1 }}
            aria-label={t('providers.models')}
            value={config.activeModelId}
            disabled={!activeProvider?.models.length}
            onChange={(e) => void patch({ activeModelId: e.target.value })}
          >
            {activeProvider?.models.length ? (
              activeProvider.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.id}
                </option>
              ))
            ) : (
              <option value="">—</option>
            )}
          </select>
        </div>
        <details className="form-advanced model-options">
          <summary className="form-advanced__summary">{t('models.options')}</summary>
          <Row label={t('models.reasoningLevel')} desc={t('models.reasoningLevel.desc')} htmlFor="reasoning-level">
            <select
              id="reasoning-level"
              className="at-select"
              style={{ width: 140 }}
              value={config.reasoningLevel}
              onChange={(e) => void patch({ reasoningLevel: e.target.value })}
            >
              {(['off', 'low', 'medium', 'high', 'max'] as const).map((lv) => (
                <option key={lv} value={lv}>
                  {t(`level.${lv}`)}
                </option>
              ))}
            </select>
          </Row>
          <Row label={t('models.showReasoning')} desc={t('models.showReasoning.desc')}>
            <Switch label={t('models.showReasoning')} checked={config.showReasoning} onChange={() => void patch((latest) => ({ showReasoning: !latest.showReasoning }))} />
          </Row>
          <Row label={t('models.maxTokens')} htmlFor="max-tokens">
            <NumberField
              id="max-tokens"
              value={config.maxTokens}
              min={64}
              max={32768}
              suffix="tokens"
              onCommit={(v) => patch({ maxTokens: v })}
            />
          </Row>
          <Row label={t('models.temperature')} htmlFor="temperature">
            <Field
              id="temperature"
              width={110}
              placeholder={t('common.default')}
              value={config.temperature == null ? '' : String(config.temperature)}
              onCommit={(v) => {
                const s = v.trim()
                if (!s) return patch({ temperature: null })
                const n = Number(s)
                return n >= 0 && n <= 2 ? patch({ temperature: n }) : false
              }}
            />
          </Row>
          <Row label={t('models.timeout')} htmlFor="request-timeout">
            <NumberField
              id="request-timeout"
              value={config.requestTimeoutSec}
              min={5}
              max={600}
              suffix={t('models.timeout.desc')}
              onCommit={(v) => patch({ requestTimeoutSec: v })}
            />
          </Row>
        </details>
      </Section>

      <Section title={t('providers.section.services')}>
        <div className="prov-layout" style={{ padding: 14 }}>
          <div className="prov-list">
            {config.providers.map((p) => (
              <button
                key={p.id}
                className={`prov-list__item${p.id === editing?.id ? ' prov-list__item--active' : ''}`}
                onClick={() => setEditingId(p.id)}
              >
                <span className="prov-list__name">{p.name}</span>
                <span className="prov-list__status">
                  {p.id === config.activeProviderId && <strong>{t('providers.section.active')} · </strong>}
                  {p.hasKey ? t('providers.keySaved') : LOCAL_PROVIDER_URL.test(p.baseUrl) ? t('providers.keyOptional') : t('providers.keyRequired')}
                </span>
              </button>
            ))}
            <button className="prov-list__add" onClick={() => setAdding(true)}>
              + {t('providers.add')}
            </button>
          </div>
          <div className="prov-detail">
            {editing ? (
              <ProviderForm key={editing.id} provider={editing} formModel={formModel} />
            ) : (
              <div className="at-hint" style={{ padding: 12 }}>
                {t('providers.empty.message')}
              </div>
            )}
          </div>
        </div>
      </Section>

      {adding ? (
        <AddProviderModal
          onClose={() => setAdding(false)}
          onAdded={(id) => {
            setEditingId(id)
            setAdding(false)
          }}
        />
      ) : null}
    </>
  )
}

/* ============================== provider detail form ============================== */

function connection(provider: PublicProvider): string {
  const { kind, baseUrl, customHeaders, keyHint } = provider
  return JSON.stringify([kind, baseUrl, customHeaders, keyHint])
}

function ProviderForm({ provider, formModel }: {
  provider: PublicProvider
  formModel: React.RefObject<string | undefined>
}): React.JSX.Element {
  const t = useT()
  const config = useSettingsStore((s) => s.config)!
  const patch = useSettingsStore((s) => s.patch)
  const [keyInput, setKeyInput] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [keySaved, setKeySaved] = useState(false)
  const [testBusy, setTestBusy] = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string; model?: string } | null>(null)
  const [modelsBusy, setModelsBusy] = useState(false)
  const [modelsNote, setModelsNote] = useState<{ ok: boolean; text: string; fetched?: Set<string> } | null>(null)

  const savedConfig = useSettingsStore((s) => s.savedConfig)
  const unsavedKey = !!keyInput.trim()
  const endpoint = connection(provider)
  const preset = PROVIDER_PRESETS.find((pr) => provider.id.startsWith(`p-${pr.id}-`))
  const fetched = modelsNote?.fetched
  const targetModel = (cfg: PublicConfig, p: PublicProvider) => {
    if (cfg.activeProviderId === p.id && cfg.activeModelId) return cfg.activeModelId
    if (p.lastModelId) return p.lastModelId
    if (fetched && connection(p) === endpoint) {
      const match = preset?.models.find((m) => fetched.has(m.id) && p.models.some((item) => item.id === m.id))
      if (match) return match.id
    }
    return p.models[0]?.id
  }
  const model = targetModel(config, provider)
  useLayoutEffect(() => { formModel.current = model }, [formModel, model])
  const testNote = testResult?.model === model ? testResult : null
  useEffect(() => setTestResult(null), [endpoint, model])
  useEffect(() => setModelsNote(null), [endpoint])

  const savedTarget = async () => {
    const latest = await savedConfig()
    const current = latest?.providers.find((p) => p.id === provider.id)
    if (!latest || !current) return
    return { endpoint: connection(current), model: targetModel(latest, current), provider: current }
  }

  const update = (partial: Partial<ProviderConfig> | ((provider: ProviderConfig) => Partial<ProviderConfig>)) =>
    patch((latest) => ({
      providers: latest.providers.map((p) => (p.id === provider.id ? { ...p, ...(typeof partial === 'function' ? partial(p) : partial) } : p))
    }))

  const activate = (modelId: string) => patch({ activeProviderId: provider.id, activeModelId: modelId })

  const saveKey = async (): Promise<void> => {
    const k = keyInput.trim()
    if (!k) return
    try {
      const latestCfg = await savedConfig()
      const curActive = latestCfg?.providers.find((p) => p.id === latestCfg.activeProviderId)
      const activeReady = Boolean(
        curActive && (LOCAL_PROVIDER_URL.test(curActive.baseUrl) || curActive.hasKey || curActive.keyHint)
      )
      const nextPatch: Record<string, unknown> = { secrets: { [provider.id]: k } }
      if (!activeReady) {
        nextPatch.activeProviderId = provider.id
        nextPatch.activeModelId = model ?? provider.lastModelId ?? provider.models[0]?.id ?? ''
      }
      await patch(nextPatch)
    } catch {
      return // The settings banner reports the failure. Keep the draft for retry.
    }
    setKeyInput((draft) => draft === keyInput ? '' : draft)
    setShowKey(false)
    setKeySaved(true)
    window.setTimeout(() => setKeySaved(false), 1600)
  }

  const test = async (): Promise<void> => {
    setTestBusy(true)
    setTestResult(null)
    try {
      const target = await savedTarget()
      if (!target) return
      const res = await window.api.config.testProvider(provider.id, target.model)
      const latest = await savedTarget()
      if (latest?.endpoint !== target.endpoint || latest.model !== target.model) return
      setTestResult({
        model: target.model,
        ok: res.ok,
        text: res.ok
          ? res.sample
            ? t('providers.test.okSample', { ms: res.latencyMs ?? 0, sample: res.sample })
            : t('providers.test.ok', { ms: res.latencyMs ?? 0 })
          : t('providers.test.fail', { msg: localizeError(res.message, t) })
      })
    } catch (err) {
      setTestResult({ model, ok: false, text: t('providers.test.fail', { msg: String(err) }) })
    } finally {
      setTestBusy(false)
    }
  }

  const fetchModels = async (): Promise<void> => {
    setModelsBusy(true)
    setModelsNote(null)
    try {
      const target = await savedTarget()
      if (!target) return
      const res = await window.api.config.fetchModels(provider.id)
      if ((await savedTarget())?.endpoint !== target.endpoint) return
      if (!res.ok) {
        setModelsNote({ ok: false, text: t('providers.fetchModels.fail', { msg: localizeError(res.message ?? '', t) }) })
        return
      }
      await update((p) => {
        const existing = new Set(p.models.map((m) => m.id))
        const added = res.models.filter((m) => !existing.has(m.id))
        return { models: [...p.models, ...added] }
      })
      let autoActivated = false
      if (res.models.length > 0 && LOCAL_PROVIDER_URL.test(provider.baseUrl)) {
        const latestCfg = await savedConfig()
        const curActive = latestCfg?.providers.find((p) => p.id === latestCfg.activeProviderId)
        const activeReady = Boolean(
          curActive && (LOCAL_PROVIDER_URL.test(curActive.baseUrl) || curActive.hasKey || curActive.keyHint)
        )
        if (!activeReady) {
          await patch({ activeProviderId: provider.id, activeModelId: res.models[0].id })
          autoActivated = true
        }
      }
      setModelsNote({
        ok: true,
        text: t(autoActivated ? 'providers.fetchModels.okActivated' : 'providers.fetchModels.ok', { n: res.models.length }),
        fetched: new Set(res.models.map((m) => m.id))
      })
    } catch (err) {
      setModelsNote({ ok: false, text: t('providers.fetchModels.fail', { msg: String(err) }) })
    } finally {
      setModelsBusy(false)
    }
  }

  const removeProvider = async (): Promise<void> => {
    await patch((latest) => ({
      providers: latest.providers.filter((p) => p.id !== provider.id),
      secrets: { [provider.id]: null } as unknown as Record<string, unknown>
    }))
  }

  const headersText = useMemo(
    () =>
      Object.entries(provider.customHeaders ?? {})
        .map(([k, v]) => `${k}: ${v}`)
        .join('\n'),
    [provider.customHeaders]
  )

  return (
    <div className="form-grid">
      <div className="provider-identity">
        <div>
          <label htmlFor="provider-name" className="form-field__label">{t('providers.name')}</label>
          <Field id="provider-name" value={provider.name} onCommit={(v) => {
            const name = v.trim()
            return name && name !== provider.name ? update({ name }) : false
          }} />
        </div>

        <div>
          <label htmlFor="provider-kind" className="form-field__label">{t('providers.kind')}</label>
          <select
            id="provider-kind"
            className="at-select"
            value={provider.kind}
            onChange={(e) => update({ kind: e.target.value as ProviderKind })}
          >
            <option value="openai-compatible">{t('providers.kind.openai')}</option>
            <option value="anthropic">{t('providers.kind.anthropic')}</option>
          </select>
        </div>
      </div>

      <div>
        <label htmlFor="provider-url" className="form-field__label">{t('providers.baseUrl')}</label>
        <Field
          id="provider-url"
          value={provider.baseUrl}
          placeholder="https://api.example.com/v1"
          onCommit={(v) => update({ baseUrl: v.trim() })}
        />
      </div>

      <div>
        <div className="form-actions" style={{ justifyContent: 'space-between', marginBottom: 5 }}>
          <label className="form-field__label" htmlFor="api-key" style={{ margin: 0 }}>{t('providers.apiKey')}</label>
          {preset?.docsUrl ? (
            <Button size="sm" variant="ghost" onClick={() => window.api.app.openExternal(preset.docsUrl!)}>
              <ExternalIcon size={11} /> {t('providers.docs')}
            </Button>
          ) : null}
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input
            className="at-input"
            id="api-key"
            type={showKey ? 'text' : 'password'}
            value={keyInput}
            placeholder={
              provider.hasKey
                ? t('providers.apiKey.saved', { hint: provider.keyHint })
                : LOCAL_PROVIDER_URL.test(provider.baseUrl) ? t('providers.keyOptional') : t('providers.apiKey.placeholder')
            }
            onChange={(e) => setKeyInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) void saveKey()
            }}
          />
          <IconButton
            title={showKey ? t('providers.apiKey.hide') : t('providers.apiKey.show')}
            onClick={() => setShowKey((v) => !v)}
          >
            {showKey ? <EyeOffIcon size={14} /> : <EyeIcon size={14} />}
          </IconButton>
          <Button size="sm" variant="primary" disabled={!unsavedKey} onClick={() => void saveKey()}>
            {keySaved && !keyInput ? t('common.saved') : t('common.save')}
          </Button>
          {provider.hasKey ? (
            <Button size="sm" onClick={() => void patch({ secrets: { [provider.id]: null } })}>
              {t('common.delete')}
            </Button>
          ) : null}
        </div>
      </div>

      <div className="form-actions">
        <Button size="sm" onClick={() => void test()} disabled={testBusy || unsavedKey}>
          {testBusy ? <Spinner size={11} /> : null}
          {t('providers.test')}
        </Button>
        {unsavedKey ? <span className="at-hint">{t('providers.apiKey.saveFirst')}</span> : testNote ? (
          <span role="status" className={`at-hint ${testNote.ok ? 'at-hint--ok' : 'at-hint--err'}`}>
            {model && `${model} · `}{testNote.text}
          </span>
        ) : model ? (
          <span className="at-hint">{t('providers.test.model')} · {model}</span>
        ) : null}
        {!unsavedKey && testNote?.ok && model && config.activeProviderId !== provider.id ? (
          <Button size="sm" variant="primary" onClick={() => void activate(model)}>
            {t('providers.models.use')}
          </Button>
        ) : null}
      </div>

      <hr className="form-sep" />

      <div>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 6
          }}
        >
          <label className="form-field__label" style={{ margin: 0 }}>
            {t('providers.models')}
          </label>
          <Button size="sm" onClick={() => void fetchModels()} disabled={modelsBusy || unsavedKey}>
            {modelsBusy ? <Spinner size={11} /> : <RefreshIcon size={11} />}
            {t('providers.fetchModels')}
          </Button>
        </div>
        <ModelsEditor
          provider={provider}
          fetched={unsavedKey ? undefined : fetched}
          isActiveProvider={config.activeProviderId === provider.id}
          activeModelId={config.activeModelId}
          onChange={(change) => update((p) => ({ models: change(p.models) }))}
          onActivateModel={activate}
        />
        {!unsavedKey && modelsNote ? (
          <div className={`form-hint ${modelsNote.ok ? 'at-hint--ok' : 'at-hint--err'}`}>
            {modelsNote.text}
          </div>
        ) : null}
      </div>

      <details className="form-advanced">
        <summary className="form-advanced__summary">{t('providers.advanced')}</summary>
        <div className="form-advanced__body">
          <div>
            <label htmlFor="reasoning-style" className="form-field__label">{t('providers.reasoningStyle')}</label>
            <select
              id="reasoning-style"
              className="at-select"
              value={provider.reasoningStyle}
              onChange={(e) => update({ reasoningStyle: e.target.value as ReasoningStyle })}
            >
              <option value="auto">{t('providers.reasoningStyle.auto')}</option>
              <option value="effort">{t('providers.reasoningStyle.effort')}</option>
              <option value="deepseek">{t('providers.reasoningStyle.deepseek')}</option>
              <option value="anthropic">{t('providers.reasoningStyle.anthropic')}</option>
              <option value="openrouter">{t('providers.reasoningStyle.openrouter')}</option>
              <option value="none">{t('providers.reasoningStyle.none')}</option>
            </select>
            <div className="form-hint">{t('providers.reasoningStyle.desc')}</div>
          </div>

          <div>
            <label htmlFor="provider-headers" className="form-field__label">{t('providers.headers')}</label>
            <Field
              id="provider-headers"
              multiline
              mono
              rows={3}
              value={headersText}
              placeholder={'X-Custom-Header: value'}
              onCommit={(v) => update({ customHeaders: parseHeaders(v) })}
            />
            {headersText.trim() ? <div className="form-hint">{t('providers.headers.securityNote')}</div> : null}
          </div>
        </div>
      </details>

      <hr className="form-sep" />

      <div className="form-actions">
        <span style={{ flex: 1 }} />
        <ConfirmButton
          label={t('providers.delete')}
          confirmLabel={t('common.confirmDelete')}
          cancelLabel={t('common.cancel')}
          onConfirm={removeProvider}
        />
      </div>
    </div>
  )
}

/* ============================== models editor ============================== */

function ModelsEditor({
  provider,
  fetched,
  isActiveProvider,
  activeModelId,
  onChange,
  onActivateModel
}: {
  provider: PublicProvider
  fetched?: ReadonlySet<string>
  isActiveProvider: boolean
  activeModelId: string
  onChange: (change: (models: ModelInfo[]) => ModelInfo[]) => void
  onActivateModel: (modelId: string) => void
}): React.JSX.Element {
  const t = useT()
  const [draft, setDraft] = useState('')
  const [filter, setFilter] = useState('')
  const [revealId, setRevealId] = useState('')

  const reveal = (row: HTMLDivElement | null): void => {
    if (!row) return
    row.scrollIntoView({ block: 'nearest' })
    setRevealId('')
  }

  const visibleModels = useMemo(() => {
    const q = filter.trim().toLowerCase()
    if (!q) return provider.models
    return provider.models.filter((m) => m.id.toLowerCase().includes(q))
  }, [provider.models, filter])

  const add = (): void => {
    const id = draft.trim()
    if (!id) return
    setRevealId(id)
    if (filter.trim()) setFilter(id)
    if (provider.models.some((m) => m.id === id)) {
      setDraft('')
      return
    }
    onChange((models) => models.some((m) => m.id === id) ? models : [...models, { id }])
    setDraft('')
  }

  return (
    <div>
      <div className="prov-models">
        {provider.models.length > 6 || filter ? (
          <div className="prov-models__search">
            <div className="history-search" style={{ padding: '4px 8px' }}>
              <SearchIcon size={13} />
              <input
                className="history-search__input"
                value={filter}
                placeholder={t('providers.models.search')}
                onChange={(e) => setFilter(e.target.value)}
              />
            </div>
          </div>
        ) : null}
        {provider.models.length === 0 ? (
          <div className="prov-models__empty">{t('providers.models.empty')}</div>
        ) : visibleModels.length === 0 ? (
          <div className="prov-models__empty">{t('providers.models.noMatch')}</div>
        ) : (
          <div className="prov-models__list">
            {visibleModels.map((m) => {
              const isCurrent = isActiveProvider && activeModelId === m.id
              return (
                <div key={m.id} className="prov-models__row" ref={m.id === revealId ? reveal : undefined}>
                  <span className="prov-models__id" title={m.id}>{m.id}</span>
                  {fetched?.has(m.id) && <span className="at-badge">{t('providers.models.fetched')}</span>}
                  {isCurrent ? (
                    <span className="at-badge at-badge--accent">{t('prompts.inUse')}</span>
                  ) : (
                    <Button size="sm" variant="ghost" onClick={() => onActivateModel(m.id)}>
                      {t('providers.models.use')}
                    </Button>
                  )}
                  <label className="prov-models__check" title={t('providers.models.reasoningHint')}>
                    <input
                      type="checkbox"
                      checked={m.reasoning !== false}
                      onChange={(e) => {
                        const checked = e.target.checked
                        onChange((models) =>
                          models.map((x) =>
                            x.id === m.id ? { ...x, reasoning: checked } : x
                          )
                        )
                      }}
                    />
                    {t('providers.models.reasoning')}
                  </label>
                  <IconButton
                    title={t('common.delete')}
                    onClick={() => onChange((models) => models.filter((x) => x.id !== m.id))}
                  >
                    <TrashIcon size={12} />
                  </IconButton>
                </div>
              )
            })}
          </div>
        )}
      </div>
      <div className="form-actions" style={{ marginTop: 8 }}>
        <input
          className="at-input"
          style={{ flex: 1 }}
          value={draft}
          placeholder={t('providers.models.placeholder')}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
              e.preventDefault()
              add()
            }
          }}
        />
        <Button size="sm" onClick={add} disabled={!draft.trim()}>
          {t('providers.models.add')}
        </Button>
      </div>
    </div>
  )
}

/* ============================== add provider modal ============================== */

function AddProviderModal({
  onClose,
  onAdded
}: {
  onClose: () => void
  onAdded: (id: string) => void
}): React.JSX.Element {
  const t = useT()
  const patch = useSettingsStore((s) => s.patch)

  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    el.querySelector('button')!.focus()
    return () => el.close()
  }, [])

  const add = async (preset: ProviderPreset): Promise<void> => {
    const provider = providerFromPreset(preset)
    await patch((latest) => ({ providers: [...latest.providers, provider] }))
    onAdded(provider.id)
  }

  return (
    <dialog ref={dialog} className="modal" closedby="any" onClose={onClose} aria-labelledby="preset-title">
      <div className="modal__title" id="preset-title">{t('providers.addPreset')}</div>
      <div className="modal__list">
        {PROVIDER_PRESETS.map((preset) => (
          <button key={preset.id} className="modal__item" onClick={() => void add(preset)}>
            <span>{preset.name}</span>
            {!preset.requiresKey && preset.baseUrl.includes('localhost') ? (
              <span className="modal__item-hint">{t('providers.localTag')}</span>
            ) : null}
          </button>
        ))}
      </div>
    </dialog>
  )
}

/* ============================== helpers ============================== */

function parseHeaders(text: string): Record<string, string> | undefined {
  const headers: Record<string, string> = {}
  for (const line of text.split('\n')) {
    const idx = line.indexOf(':')
    if (idx > 0) {
      const k = line.slice(0, idx).trim()
      const v = line.slice(idx + 1).trim()
      if (k) headers[k] = v
    }
  }
  return Object.keys(headers).length ? headers : undefined
}
