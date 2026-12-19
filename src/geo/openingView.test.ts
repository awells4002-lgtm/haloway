import { describe, expect, it } from 'vitest'
import {
  CITY_ZOOM,
  CONTINENTAL_US_CENTER,
  CONTINENTAL_US_ZOOM,
  LIVE_LOCATION_ZOOM,
  openingViewFor,
} from './openingView'

describe('opening map view', () => {
  it('prefers the live GPS fix over approximate and continental fallbacks', () => {
    const view = openingViewFor(
      { lng: -73.9855, lat: 40.758 },
      { available: true, latitude: 41.88, longitude: -87.63 },
    )
    expect(view.source).toBe('gps')
    expect(view.center).toEqual({ lng: -73.9855, lat: 40.758 })
    expect(view.zoom).toBe(LIVE_LOCATION_ZOOM)
  })

  it('uses Cloudflare approximate location at city zoom when GPS is unavailable', () => {
    const view = openingViewFor(null, {
      available: true,
      latitude: 41.8781,
      longitude: -87.6298,
      city: 'Chicago',
    })
    expect(view.source).toBe('approx')
    expect(view.center).toEqual({ lng: -87.6298, lat: 41.8781 })
    expect(view.zoom).toBe(CITY_ZOOM)
  })

  it('falls back to a continental US view instead of San Francisco', () => {
    const view = openingViewFor(null, { available: false })
    expect(view.source).toBe('continental')
    expect(view.center).toEqual(CONTINENTAL_US_CENTER)
    expect(view.zoom).toBe(CONTINENTAL_US_ZOOM)
    expect(view.center.lng).not.toBeCloseTo(-122.4194)
    expect(view.center.lat).not.toBeCloseTo(37.7749)
  })
})
