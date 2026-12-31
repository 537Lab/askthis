import { app, safeStorage } from 'electron'
import { join } from 'node:path'
import { readFileSync, existsSync, unlinkSync } from 'node:fs'
import type {
  AppConfig,
  PromptPreset,
  ProviderConfig,
  PublicConfig,
  ReasoningLevel,
  SelectionMode,
  ThemePref,
  LocalePref
} from '@shared/types'
import {
  CONFIG_VERSION,
  DEFAULT_APPEND_SHORTCUT,
  DEFAULT_MAX_TOKENS,
  DEFAULT_SHORTCUT,
  MAC_DEFAULT_APPEND_SHORTCUT,
  MAC_DEFAULT_SHORTCUT,
  BUILTIN_PROMPTS,
  LEGACY_BUILTIN_PROMPT_SYSTEMS_V2,
  LEGACY_LOOKUP_SYSTEMS_V7,
  LEGACY_MAX_TOKENS_V7,
  LEGACY_UNSLOP_ZH_SYSTEM_V6,
  createDefaultConfig
} from '@shared/defaults'
import { resolveLocale } from '@shared/i18n'
import {
  ADHD_READ_PROMPT,
  EXAM_TRANSLATE_PROMPT,
  STEP_TRACE_PROMPT,
  UNSLOP_ZH_PROMPT,
  PROVIDER_PRESETS,
  providerFromPreset
} from '@shared/presets'
import { ensureDir, writeFileAtomic } from './utils/fs'

const REASONING_LEVELS: ReasoningLevel[] = ['off', 'low', 'medium', 'high', 'max']
const SELECTION_MODES: SelectionMode[] = ['auto', 'clipboard', 'manual']
const THEMES: ThemePref[] = ['system', 'light', 'dark']
const LOCALES: LocalePref[] = ['system', 'zh-CN', 'en-US']
const VALID_REASONING_STYLES: Array<ProviderConfig['reasoningStyle']> = [
  'auto',
  'effort',
  'deepseek',
  'anthropic',
  'openrouter',
  'none'
]

/** Migrate legacy style names from early builds. */
const LEGACY_STYLE_MAP: Record<string, ProviderConfig['reasoningStyle']> = {
  'openai-effort': 'effort',
  'deepseek-thinking': 'deepseek',
  'anthropic-thinking': 'anthropic'
}

interface SecretsFile {
  encrypted: boolean
  data: string
}

function clamp(n: unknown, min: number, max: number, fallback: number): number {
  const v = typeof n === 'number' && Number.isFinite(n) ? n : fallback
  return Math.min(max, Math.max(min, Math.round(v)))
}

function maskKey(key: string | undefined): string {
  if (!key) return ''
  if (key.length <= 8) return '••••'
  return `${key.slice(0, 4)}…${key.slice(-4)}`
}

export interface ConfigPatch extends Partial<AppConfig> {
  /** Set a provider key (string), or remove it (null). Values never touch disk unencrypted. */
  secrets?: Record<string, string | null>
}

/**
 * Persistent configuration store.
 * - config.json  : everything except secrets (human-readable, safe to share)
 * - secrets.dat  : API keys, encrypted via the OS keychain when available
 */
export class ConfigStore {
  private configPath: string
  private secretsPath: string
  private config!: AppConfig
  private keys = new Map<string, string>()
  private listeners = new Set<() => void>()

  constructor(private dir: string) {
    this.configPath = join(dir, 'config.json')
    this.secretsPath = join(dir, 'secrets.dat')
    this.load()
  }

  /* ------------------------------ loading ------------------------------ */

  private load(): void {
    ensureDir(this.dir)
    this.firstRun = !existsSync(this.configPath)
    const raw = this.firstRun ? null : JSON.parse(readFileSync(this.configPath, 'utf8')) as Partial<AppConfig>
    if (!this.firstRun && (!raw || typeof raw !== 'object' || Array.isArray(raw))) {
      throw new Error('Invalid configuration object')
    }
    if (raw) this.migrateRawConfig(raw)
    this.config = raw ? this.sanitize({ ...createDefaultConfig(), ...raw }) : this.seed()
    this.persistConfig() // normalise + migrate on disk
    // NOTE: secrets are NOT loaded here — see initSecrets(). Deferring the
    // keychain access keeps a possible authorization prompt (which can appear
    // after app updates) from blocking application startup.
  }

  private migrateRawConfig(raw: Partial<AppConfig>): void {
    // v1 wrote clipboardFallback=true by default, with no record of opt-in.
    // Migrate only auto capture; explicit clipboard/manual modes stay intact.
    // Once versioned, a newly enabled fallback remains an explicit user choice.
    if ((typeof raw.version !== 'number' || raw.version < 2) &&
        (raw.selectionMode === undefined || raw.selectionMode === 'auto')) {
      raw.clipboardFallback = false
    }
    // v3 improves built-in prompt wording (explicit response language & general-definition-first
    // accuracy). Only upgrade entries whose system text still matches the exact v1/v2 default so
    // user customisations, renames, templates, ordering, and deletions stay untouched.
    if ((typeof raw.version !== 'number' || raw.version < 3) && Array.isArray(raw.prompts)) {
      const builtinById = new Map(BUILTIN_PROMPTS.map((p) => [p.id, p]))
      raw.prompts = raw.prompts.map((p) => {
        if (!p || typeof p !== 'object' || typeof p.id !== 'string' || typeof p.system !== 'string') return p
        const legacySystem = Object.hasOwn(LEGACY_BUILTIN_PROMPT_SYSTEMS_V2, p.id)
          ? LEGACY_BUILTIN_PROMPT_SYSTEMS_V2[p.id]
          : undefined
        if (legacySystem === undefined || p.system !== legacySystem) return p
        const next = builtinById.get(p.id)
        return next ? { ...p, system: next.system } : p
      })
    }
    if ((typeof raw.version !== 'number' || raw.version < 4) && Array.isArray(raw.prompts) &&
        !raw.prompts.some((p) => p?.id === ADHD_READ_PROMPT.id)) {
      raw.prompts = [...raw.prompts, ADHD_READ_PROMPT]
    }
    if ((typeof raw.version !== 'number' || raw.version < 5) && Array.isArray(raw.prompts)) {
      const prompts = raw.prompts
      const missing = [EXAM_TRANSLATE_PROMPT, STEP_TRACE_PROMPT].filter(
        (preset) => !prompts.some((p) => p?.id === preset.id)
      )
      raw.prompts = [...prompts, ...missing]
    }
    if ((typeof raw.version !== 'number' || raw.version < 6) && Array.isArray(raw.prompts) &&
        !raw.prompts.some((p) => p?.id === UNSLOP_ZH_PROMPT.id)) {
      raw.prompts = [...raw.prompts, UNSLOP_ZH_PROMPT]
    }
    // v7 upgrades only the exact untouched v6 `unslop-zh` built-in prompt so custom
    // edits, renames, templates, ordering, non-builtin copies, and deletions stay intact.
    if ((typeof raw.version !== 'number' || raw.version < 7) && Array.isArray(raw.prompts)) {
      raw.prompts = raw.prompts.map((p) => {
        if (!p || typeof p !== 'object' || p.id !== UNSLOP_ZH_PROMPT.id || p.builtin === false || typeof p.system !== 'string') {
          return p
        }
        if (p.system !== LEGACY_UNSLOP_ZH_SYSTEM_V6) return p
        return { ...p, system: UNSLOP_ZH_PROMPT.system }
      })
    }
    // v8 lets the lookup presets write LaTeX and raises the old default output cap.
    // Edited prompts and any other token limit are user choices and stay as they are.
    if (typeof raw.version !== 'number' || raw.version < 8) {
      if (raw.maxTokens === LEGACY_MAX_TOKENS_V7) raw.maxTokens = DEFAULT_MAX_TOKENS
      if (Array.isArray(raw.prompts)) {
        raw.prompts = raw.prompts.map((p) => {
          if (!p || p.builtin === false || !Object.hasOwn(LEGACY_LOOKUP_SYSTEMS_V7, p.id) ||
              p.system !== LEGACY_LOOKUP_SYSTEMS_V7[p.id]) return p
          return { ...p, system: BUILTIN_PROMPTS.find((b) => b.id === p.id)!.system }
        })
      }
    }
  }

  /**
   * Load persisted API keys. Call once the app is fully initialised (tray and
   * shortcut live). Does not touch the keychain at all when no key was ever
   * saved, so a fresh install never triggers a keychain prompt.
   */
  initSecrets(): void {
    if (this.secretsInitialized) return
    if (!existsSync(this.secretsPath)) {
      this.secretsInitialized = true
      return
    }
    try {
      this.encryptionAvailable = safeStorage.isEncryptionAvailable()
    } catch {
      this.encryptionAvailable = false
    }
    this.secretsInitialized = this.loadSecrets()
    this.listeners.forEach((cb) => {
      try {
        cb()
      } catch (err) {
        console.warn('[store] listener failed:', err)
      }
    })
  }

  private secretsInitialized = false
  private encryptionAvailable: boolean | null = null
  private firstRun = false
  private pendingKeyRevocations = new Set<string>()

  /** True when the config file did not exist yet (fresh install). */
  get isFirstRun(): boolean {
    return this.firstRun
  }

  /** First run: seed with built-in prompts and two ready-to-configure providers. */
  private seed(): AppConfig {
    const cfg = createDefaultConfig()
    if (process.platform === 'darwin') {
      cfg.shortcut = MAC_DEFAULT_SHORTCUT
      cfg.appendShortcut = MAC_DEFAULT_APPEND_SHORTCUT
    }
    cfg.prompts = [...BUILTIN_PROMPTS]
    const systemLanguage = app?.getPreferredSystemLanguages?.()[0] ?? 'zh-CN'
    cfg.activePromptId = resolveLocale('system', systemLanguage) === 'zh-CN' ? 'lookup-zh' : 'lookup-en'
    const deepseek = PROVIDER_PRESETS.find((p) => p.id === 'deepseek')
    const openai = PROVIDER_PRESETS.find((p) => p.id === 'openai')
    cfg.providers = [deepseek, openai].filter(Boolean).map((p) => providerFromPreset(p!))
    cfg.activeProviderId = cfg.providers[0]?.id ?? ''
    cfg.activeModelId = cfg.providers[0]?.models[0]?.id ?? ''
    return cfg
  }

  private loadSecrets(): boolean {
    try {
      if (!existsSync(this.secretsPath)) return true
      const raw = JSON.parse(readFileSync(this.secretsPath, 'utf8')) as SecretsFile
      let json: string
      if (raw.encrypted) {
        if (this.encryptionAvailable !== true) {
          console.warn('[store] secrets are encrypted but OS encryption is unavailable; keys not loaded')
          return false
        }
        json = safeStorage.decryptString(Buffer.from(raw.data, 'base64'))
      } else {
        json = raw.data
      }
      const obj = JSON.parse(json) as Record<string, string>
      if (!obj || typeof obj !== 'object' || Array.isArray(obj) ||
          Object.values(obj).some((v) => typeof v !== 'string')) {
        throw new Error('Invalid stored keys')
      }
      const revokedAny = Object.keys(obj).some((k) => this.pendingKeyRevocations.has(k))
      this.keys = new Map(Object.entries(obj).filter(([k, v]) => typeof v === 'string' && v.length > 0 && !this.pendingKeyRevocations.has(k)))
      if (revokedAny) {
        if (!this.saveSecrets(this.keys, this.config.allowPlaintextSecrets)) {
          return false
        }
      }
      this.pendingKeyRevocations.clear()
      return true
    } catch (err) {
      console.warn('[store] failed to load secrets:', err)
      return false
    }
  }

  /** Returns false when keys could not be persisted securely. */
  private saveSecrets(keys: Map<string, string>, allowPlaintextSecrets: boolean): boolean {
    const json = JSON.stringify(Object.fromEntries(keys))
    let enc = false
    try {
      enc = safeStorage.isEncryptionAvailable()
    } catch {
      enc = false
    }
    this.encryptionAvailable = enc
    if (enc) {
      const file: SecretsFile = {
        encrypted: true,
        data: safeStorage.encryptString(json).toString('base64')
      }
      writeFileAtomic(this.secretsPath, JSON.stringify(file), 0o600)
      return true
    }
    if (allowPlaintextSecrets) {
      // Explicit user opt-in only — never downgrade silently.
      const file: SecretsFile = { encrypted: false, data: json }
      writeFileAtomic(this.secretsPath, JSON.stringify(file), 0o600)
      return true
    }
    if (existsSync(this.secretsPath)) {
      const stored = JSON.parse(readFileSync(this.secretsPath, 'utf8')) as SecretsFile
      if (stored.encrypted) throw new Error('Secure storage unavailable; refusing to replace encrypted keys')
      unlinkSync(this.secretsPath)
    }
    console.warn(
      '[store] OS keychain unavailable and plaintext storage not allowed — keys kept in memory only'
    )
    return false
  }

  /* ------------------------------ access ------------------------------ */

  get(): AppConfig {
    return this.config
  }

  getPublic(): PublicConfig {
    return {
      ...this.config,
      providers: this.config.providers.map((p) => ({
        ...p,
        hasKey: this.keys.has(p.id) && this.keys.get(p.id) !== '',
        keyHint: maskKey(this.keys.get(p.id))
      })),
      security: {
        // null = not probed yet (no keys ever saved) — assume available.
        encryptionAvailable: this.encryptionAvailable ?? true,
        plaintextAllowed: this.config.allowPlaintextSecrets
      }
    }
  }

  getApiKey(providerId: string): string | undefined {
    this.initSecrets() // idempotent; covers the "query before the deferred load" case
    return this.keys.get(providerId)
  }

  onChange(cb: () => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  /* ------------------------------ mutation ------------------------------ */

  patch(patch: ConfigPatch): void {
    const { secrets, ...rest } = patch
    if (Object.hasOwn(rest, 'providers') && !Array.isArray(rest.providers)) {
      throw new Error('Invalid providers payload')
    }
    if (Object.hasOwn(rest, 'version')) this.migrateRawConfig(rest)
    const next = this.sanitize({ ...this.config, ...rest })
    const originOf = (value: string): string | null => {
      try {
        return new URL(value).origin
      } catch {
        return null
      }
    }
    const changedOrigins: string[] = []
    const removedProviders: string[] = []
    if (Array.isArray(rest.providers)) {
      const previous = new Map(this.config.providers.map((p) => [p.id, p.baseUrl]))
      const nextIds = new Set(next.providers.map((p) => p.id))
      for (const { id, baseUrl } of next.providers) {
        const old = previous.get(id)
        if (old === undefined || old === baseUrl) continue
        const oldOrigin = originOf(old)
        if (oldOrigin === null || oldOrigin !== originOf(baseUrl)) {
          changedOrigins.push(id)
        }
      }
      for (const id of previous.keys()) {
        if (!nextIds.has(id)) removedProviders.push(id)
      }
    }
    const updateSecrets = secrets || next.allowPlaintextSecrets !== this.config.allowPlaintextSecrets
    if (updateSecrets || changedOrigins.length) {
      this.initSecrets()
      if (!this.secretsInitialized) throw new Error('Stored keys could not be loaded; refusing to overwrite them')
    }
    const revokeNow = this.secretsInitialized ? [...changedOrigins, ...removedProviders] : changedOrigins
    let nextKeys = this.keys
    if (updateSecrets || revokeNow.some((id) => this.keys.has(id))) {
      nextKeys = new Map(this.keys)
      for (const id of revokeNow) nextKeys.delete(id)
      for (const [providerId, value] of Object.entries(secrets ?? {})) {
        if (value === null) nextKeys.delete(providerId)
        else if (typeof value === 'string' && value.length > 0) nextKeys.set(providerId, value)
      }
    }
    if (!this.secretsInitialized) {
      for (const id of removedProviders) this.pendingKeyRevocations.add(id)
    }
    this.persistConfig(next)
    if (nextKeys !== this.keys) {
      try {
        if (!this.saveSecrets(nextKeys, next.allowPlaintextSecrets)) {
          console.warn('[store] key(s) kept in memory only — secure storage unavailable')
        }
      } catch (err) {
        this.persistConfig()
        throw err
      }
    }
    this.config = next
    this.keys = nextKeys
    this.listeners.forEach((cb) => {
      try {
        cb()
      } catch (err) {
        console.warn('[store] listener failed:', err)
      }
    })
  }

  /* ------------------------------ helpers ------------------------------ */

  private sanitize(cfg: AppConfig): AppConfig {
    const defaults = createDefaultConfig()
    cfg = Object.fromEntries(Object.entries(defaults).map(([key, value]) => [
      key, Object.hasOwn(cfg, key) ? cfg[key as keyof AppConfig] : value
    ])) as unknown as AppConfig
    cfg.version = CONFIG_VERSION
    if (!LOCALES.includes(cfg.locale)) cfg.locale = 'system'
    if (!THEMES.includes(cfg.theme)) cfg.theme = 'system'
    if (!SELECTION_MODES.includes(cfg.selectionMode)) cfg.selectionMode = 'auto'
    if (!REASONING_LEVELS.includes(cfg.reasoningLevel)) cfg.reasoningLevel = 'low'
    cfg.windowWidth = clamp(cfg.windowWidth, 320, 720, 480)
    cfg.maxWindowHeight = clamp(cfg.maxWindowHeight, 200, 900, 560)
    cfg.popupFontSize = clamp(cfg.popupFontSize, 12, 18, 14)
    cfg.maxTokens = clamp(cfg.maxTokens, 64, 32768, DEFAULT_MAX_TOKENS)
    cfg.requestTimeoutSec = clamp(cfg.requestTimeoutSec, 5, 600, 60)
    cfg.historyLimit = clamp(cfg.historyLimit, 0, 500, 50)
    if (typeof cfg.shortcut !== 'string' || cfg.shortcut.trim() === '') cfg.shortcut = DEFAULT_SHORTCUT
    if (typeof cfg.appendShortcut !== 'string' || cfg.appendShortcut.trim() === '') cfg.appendShortcut = DEFAULT_APPEND_SHORTCUT
    for (const key of ['launchAtLogin', 'clipboardFallback', 'hideOnBlur', 'showReasoning', 'historyEnabled', 'allowPlaintextSecrets'] as const) {
      if (typeof cfg[key] !== 'boolean') cfg[key] = defaults[key]
    }
    if (cfg.temperature != null && (typeof cfg.temperature !== 'number' || !Number.isFinite(cfg.temperature) || cfg.temperature < 0 || cfg.temperature > 2)) {
      cfg.temperature = null
    }
    if (!Array.isArray(cfg.prompts) || cfg.prompts.length === 0) {
      cfg.prompts = [...BUILTIN_PROMPTS]
    }
    const promptIds = new Set<string>()
    cfg.prompts = cfg.prompts.filter((p): p is PromptPreset => {
      if (!p || typeof p.id !== 'string' || !p.id.trim() || promptIds.has(p.id) ||
          typeof p.name !== 'string' || typeof p.system !== 'string' || typeof p.template !== 'string') return false
      promptIds.add(p.id)
      return true
    }).map((p) => ({ id: p.id, name: p.name, system: p.system, template: p.template, builtin: p.builtin === true }))
    if (cfg.prompts.length === 0) cfg.prompts = BUILTIN_PROMPTS.map((p) => ({ ...p }))
    if (!cfg.prompts.some((p) => p.id === cfg.activePromptId)) {
      cfg.activePromptId = cfg.prompts[0]?.id ?? 'lookup-zh'
    }
    if (!Array.isArray(cfg.providers)) cfg.providers = []
    const providerIds = new Set<string>()
    cfg.providers = cfg.providers
      .filter((p): p is ProviderConfig => {
        if (!p || typeof p.id !== 'string' || !p.id.trim() || providerIds.has(p.id) || typeof p.baseUrl !== 'string') return false
        providerIds.add(p.id)
        return true
      })
      .map((p) => {
        const modelIds = new Set<string>()
        const lastModelId = p.id === cfg.activeProviderId ? cfg.activeModelId : p.lastModelId
        return {
          id: String(p.id),
          name: typeof p.name === 'string' ? p.name : p.id,
          kind: p.kind === 'anthropic' ? ('anthropic' as const) : ('openai-compatible' as const),
          baseUrl: String(p.baseUrl ?? ''),
          customHeaders:
            p.customHeaders && typeof p.customHeaders === 'object' && !Array.isArray(p.customHeaders)
              ? Object.fromEntries(Object.entries(p.customHeaders).filter(([, value]) => typeof value === 'string'))
              : undefined,
          models: Array.isArray(p.models)
            ? p.models.filter((m) => {
                if (!m || typeof m.id !== 'string' || !m.id.trim() || modelIds.has(m.id)) return false
                modelIds.add(m.id)
                return true
              }).map((m) => ({
                id: m.id,
                label: typeof m.label === 'string' ? m.label : undefined,
                reasoning: typeof m.reasoning === 'boolean' ? m.reasoning : undefined,
                contextWindow: typeof m.contextWindow === 'number' && Number.isFinite(m.contextWindow) && m.contextWindow > 0
                  ? m.contextWindow : undefined
              }))
            : [],
          lastModelId: lastModelId && modelIds.has(lastModelId) ? lastModelId : undefined,
          reasoningStyle: VALID_REASONING_STYLES.includes(p.reasoningStyle)
            ? p.reasoningStyle
            : (typeof p.reasoningStyle === 'string' && Object.hasOwn(LEGACY_STYLE_MAP, p.reasoningStyle)
                ? LEGACY_STYLE_MAP[p.reasoningStyle] : 'auto')
        }
      })
    const active = cfg.providers.find((p) => p.id === cfg.activeProviderId) ?? cfg.providers[0]
    cfg.activeProviderId = active?.id ?? ''
    cfg.activeModelId = active?.lastModelId ?? active?.models[0]?.id ?? ''
    return cfg
  }

  private persistConfig(config = this.config): void {
    writeFileAtomic(this.configPath, JSON.stringify(config, null, 2), 0o600)
  }
}
