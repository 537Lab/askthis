import { create } from 'zustand'
import type { PublicConfig } from '@shared/types'

interface SettingsStore {
  config: PublicConfig | null
  saveFailed: boolean
  savedConfig(): Promise<PublicConfig | null>
  patch(patch: Record<string, unknown> | ((config: PublicConfig) => Record<string, unknown>)): Promise<PublicConfig>
  receive(config: PublicConfig): void
  load(): Promise<void>
}

let revision = 0
let pending: Promise<unknown> = Promise.resolve()
let failedWrites = 0

export const useSettingsStore = create<SettingsStore>((set, get) => ({
  config: null,
  saveFailed: false,
  savedConfig: async () => {
    // A field can enqueue a commit on blur immediately before a provider action.
    const failures = failedWrites
    await pending
    return failures === failedWrites ? get().config : null
  },
  receive: (config) => {
    revision++
    set({ config })
  },

  load: async () => {
    const started = revision
    const config = await window.api.config.get()
    if (revision === started) get().receive(config)
  },

  patch: (patch) => {
    const result = pending.then(async () => {
      const started = revision
      const config = await window.api.config.patch(typeof patch === 'function' ? patch(get().config!) : patch)
      if (revision === started) get().receive(config)
      if (get().saveFailed) set({ saveFailed: false })
      return get().config!
    })
    pending = result.catch(() => {
      failedWrites++
      set({ saveFailed: true })
    })
    return result
  }
}))
