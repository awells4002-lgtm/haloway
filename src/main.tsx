import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import Root from './Root.tsx'

const path = window.location.pathname.replace(/\/+$/, '') || '/'
if (path === '/waitlist' || path === '/privacy') {
  document.documentElement.classList.add('waitlist-mode')
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
)
