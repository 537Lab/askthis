import { useState } from 'react'
import { BUILTIN_PROMPTS } from '@shared/defaults'
import { getPromptDescKey } from '@shared/presets'
import type { PromptPreset } from '@shared/types'
import { useT, Section, Button, ConfirmButton, Field } from '../../shared/ui'
import { useSettingsStore } from '../store'

export function PromptsSection(): React.JSX.Element {
  const t = useT()
  const config = useSettingsStore((s) => s.config)!
  const patch = useSettingsStore((s) => s.patch)
  const [editingId, setEditingId] = useState<string>(config.activePromptId)

  const editing = config.prompts.find((p) => p.id === editingId) ?? config.prompts[0]
  if (!editing) return <></>

  const update = (partial: Partial<PromptPreset>) =>
    patch((latest) => ({ prompts: latest.prompts.map((p) => (p.id === editing.id ? { ...p, ...partial } : p)) }))

  const builtinVersion = BUILTIN_PROMPTS.find((b) => b.id === editing.id)
  const modified =
    !!builtinVersion &&
    (editing.system !== builtinVersion.system ||
      editing.template !== builtinVersion.template ||
      editing.name !== builtinVersion.name)
  const isActive = config.activePromptId === editing.id

  const shortcut = navigator.platform.toLowerCase().includes('mac') ? '⌘' : 'Ctrl+'
  const move = (step: -1 | 1): void => {
    void patch((latest) => {
      const prompts = [...latest.prompts]
      const index = prompts.findIndex((p) => p.id === editing.id)
      const target = index + step
      if (index < 0 || !prompts[target]) return {}
      prompts.splice(target, 0, ...prompts.splice(index, 1))
      return { prompts }
    })
  }

  const setActive = (): void => {
    void patch({ activePromptId: editing.id })
  }

  const duplicate = async (): Promise<void> => {
    const id = `p-${Math.random().toString(36).slice(2, 8)}`
    await patch((latest) => {
      const original = latest.prompts.find((p) => p.id === editing.id)!
      const copy = { ...original, id, name: `${original.name} ${t('prompts.copySuffix')}`, builtin: false }
      return { prompts: [...latest.prompts, copy] }
    })
    setEditingId(id)
  }

  const remove = async (): Promise<void> => {
    const saved = await patch((latest) => {
      const next = latest.prompts.filter((p) => p.id !== editing.id)
      return { prompts: next, activePromptId: latest.activePromptId === editing.id ? (next[0]?.id ?? '') : latest.activePromptId }
    })
    setEditingId(saved.prompts[0]?.id ?? '')
  }

  const restore = (): void => {
    if (!builtinVersion) return
    void patch((latest) => ({
      prompts: latest.prompts.map((p) =>
        p.id === editing.id
          ? { ...p, name: builtinVersion.name, system: builtinVersion.system, template: builtinVersion.template }
          : p
      )
    }))
  }

  const addNew = async (): Promise<void> => {
    const np: PromptPreset = {
      id: `p-${Math.random().toString(36).slice(2, 8)}`,
      name: t('prompts.newName'),
      system: '',
      template: '{{text}}'
    }
    await patch((latest) => ({ prompts: [...latest.prompts, np] }))
    setEditingId(np.id)
  }

  return (
    <Section title={t('nav.prompts')}>
      <div className="prompt-layout" style={{ padding: 14 }}>
        <div className="prompt-list">
          {config.prompts.map((p, index) => {
            const descKey = getPromptDescKey(p.id)
            const desc = descKey ? t(descKey) : undefined
            return (
              <button
                key={p.id}
                title={desc}
                className={`prompt-list__item${p.id === editing.id ? ' prompt-list__item--active' : ''}`}
                onClick={() => setEditingId(p.id)}
              >
                {p.id === config.activePromptId ? <span className="prompt-list__active-dot" /> : null}
                <span className="prompt-list__meta">
                  <span className="prompt-list__name">{p.name}</span>
                  {desc ? <span className="prompt-list__desc">{desc}</span> : null}
                </span>
                {index < 6 ? <kbd className="prompt-list__shortcut">{shortcut}{index + 1}</kbd> : null}
              </button>
            )
          })}
          <button className="prov-list__add" onClick={() => void addNew()}>
            + {t('prompts.add')}
          </button>
        </div>

        <div className="prov-detail" key={editing.id}>
          <div className="form-grid">
            <div>
              <label htmlFor="prompt-name" className="form-field__label">{t('prompts.nameField')}</label>
              <Field id="prompt-name" value={editing.name} onCommit={(v) => {
                const name = v.trim()
                return name && name !== editing.name ? update({ name }) : false
              }} />
            </div>

            <div>
              <label htmlFor="prompt-system" className="form-field__label">{t('prompts.system')}</label>
              <Field
                id="prompt-system"
                multiline
                mono
                rows={9}
                value={editing.system}
                onCommit={(v) => update({ system: v })}
              />
            </div>

            <div>
              <label htmlFor="prompt-template" className="form-field__label">{t('prompts.template')}</label>
              <Field
                id="prompt-template"
                multiline
                mono
                rows={3}
                value={editing.template}
                placeholder="{{text}}"
                onCommit={(v) => update({ template: v })}
              />
              <div className="form-hint">{t('prompts.template.desc')}</div>
            </div>

            <div className="form-actions">
              {isActive ? null : (
                <Button size="sm" variant="primary" onClick={setActive}>
                  {t('prompts.setActive')}
                </Button>
              )}
              <Button size="sm" onClick={() => void duplicate()}>
                {t('prompts.duplicate')}
              </Button>
              <Button size="sm" disabled={editing === config.prompts[0]} onClick={() => move(-1)}>
                {t('prompts.moveUp')}
              </Button>
              <Button size="sm" disabled={editing === config.prompts.at(-1)} onClick={() => move(1)}>
                {t('prompts.moveDown')}
              </Button>
              {modified ? (
                <Button size="sm" onClick={restore}>
                  {t('prompts.reset')}
                </Button>
              ) : null}
              <span style={{ flex: 1 }} />
              <ConfirmButton
                label={t('prompts.delete')}
                confirmLabel={t('common.confirmDelete')}
                cancelLabel={t('common.cancel')}
                onConfirm={remove}
              />
            </div>
          </div>
        </div>
      </div>
    </Section>
  )
}
