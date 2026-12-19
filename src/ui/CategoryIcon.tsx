import type { PoiCategory } from '../types/navigation'

const GLYPHS: Record<PoiCategory, string> = {
  gas: '⛽',
  coffee: '☕',
  food: '🍽',
  groceries: '🛒',
  ev: '⚡',
}

export function CategoryIcon({ category }: { category?: PoiCategory }) {
  const key = category ?? 'food'
  return (
    <span className="category-icon" aria-hidden>
      {GLYPHS[key]}
    </span>
  )
}
