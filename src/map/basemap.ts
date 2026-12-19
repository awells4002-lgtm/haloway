import type { Appearance } from '../types/navigation'

export const BASEMAPS: Record<Appearance, { primary: string; fallback: string }> = {
  light: {
    primary: 'https://tiles.openfreemap.org/styles/liberty',
    fallback: 'https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json',
  },
  dark: {
    primary: 'https://tiles.openfreemap.org/styles/dark',
    fallback: 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json',
  },
}
