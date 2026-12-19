import App from './App.tsx'
import { PrivacyPage } from './pages/PrivacyPage'
import { WaitlistPage } from './pages/WaitlistPage'

function currentPath() {
  return window.location.pathname.replace(/\/+$/, '') || '/'
}

export default function Root() {
  const path = currentPath()
  if (path === '/waitlist') return <WaitlistPage />
  if (path === '/privacy') return <PrivacyPage />
  return <App />
}
