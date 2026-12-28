import { createRoot } from 'react-dom/client'
import { App } from './App'
import { usePopupStore } from './state'
import '../shared/theme.css'
import '../shared/components.css'
import './styles.css'

// did-finish-load can precede React's first commit.
window.api.popup.onActivate((payload) => {
  usePopupStore.getState().applyActivate(payload)
  void window.api.config.get().then((cfg) => usePopupStore.getState().setConfig(cfg))
})
window.api.popup.onQueryEvent((event) => {
  const store = usePopupStore.getState()
  if (event.type === 'delta') store.applyDeltas([event])
  else store.applyEvent(event)
})
window.api.popup.onAppendSnippet?.((payload) => {
  const store = usePopupStore.getState()
  if (payload.text.trim()) store.appendStagedSnippet(payload.text)
  else store.setStagedError(payload.issue ? `capture.${payload.issue}` : 'EMPTY_SELECTION')
})
window.api.popup.onScreenshot?.((payload) => {
  const store = usePopupStore.getState()
  if ('image' in payload) store.addImage(payload.image)
  else store.setStagedError(payload.error)
})

createRoot(document.getElementById('root')!).render(<App />)
