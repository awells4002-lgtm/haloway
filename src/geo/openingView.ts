import type { LngLat } from '../types/navigation'

export const CONTINENTAL_US_CENTER: LngLat = { lng: -98.5795, lat: 39.8283 }
export const CONTINENTAL_US_ZOOM = 3.75
export const CITY_ZOOM = 11.5
export const LIVE_LOCATION_ZOOM = 12

export type OpeningView = {
  center: LngLat
  zoom: number
  source: 'gps' | 'approx' | 'continental'
}

export type ApproxLocation = {
  available: boolean
  latitude?: number
  longitude?: number
  city?: string
  region?: string
  country?: string
}

export function openingViewFor(
  liveFix: LngLat | null,
  approx: ApproxLocation | null,
): OpeningView {
  if (liveFix) {
    return { center: liveFix, zoom: LIVE_LOCATION_ZOOM, source: 'gps' }
  }
  if (
    approx?.available &&
    Number.isFinite(approx.latitude) &&
    Number.isFinite(approx.longitude)
  ) {
    return {
      center: { lng: Number(approx.longitude), lat: Number(approx.latitude) },
      zoom: CITY_ZOOM,
      source: 'approx',
    }
  }
  return {
    center: CONTINENTAL_US_CENTER,
    zoom: CONTINENTAL_US_ZOOM,
    source: 'continental',
  }
}
