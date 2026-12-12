import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { HelpTopicProvider } from './lib/help'
import './global.css'
import { applySavedAppearance } from './lib/theme'

// Light or dark before the first paint (the account's choice is applied
// again once the profile loads).
applySavedAppearance()
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode><HelpTopicProvider><App /></HelpTopicProvider></React.StrictMode>
)

// The app's own files, kept on the device so it opens with no connection
// (public/sw.js). This used to be registered only by the notifications
// setup, so a phone that never turned notifications on had no offline copy.
// Same file and scope as OneSignal uses, so the two share it.
if ('serviceWorker' in navigator && (import.meta as any).env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch((e) => console.error("Couldn't set up offline use:", e))
  })
}
