import { useEffect, useState } from 'react'
import type { Appearance } from '../types/navigation'

function systemAppearance(): Appearance {
  if (typeof window === 'undefined') return 'light'
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export function useAppearance() {
  const [appearance, setAppearance] = useState<Appearance>(systemAppearance)

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => setAppearance(media.matches ? 'dark' : 'light')
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = appearance
    const theme = document.querySelector('meta[name="theme-color"]')
    theme?.setAttribute('content', '#3B146B')
  }, [appearance])

  return {
    appearance,
    toggleAppearance: () =>
      setAppearance((current) => (current === 'dark' ? 'light' : 'dark')),
  }
}
