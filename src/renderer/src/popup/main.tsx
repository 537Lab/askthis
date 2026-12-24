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

createRoot(document.getElementById('root')!).render(<App />)
