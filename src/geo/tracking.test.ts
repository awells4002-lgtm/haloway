import { destination, point } from '@turf/turf'
import { describe, expect, it } from 'vitest'
import type { Place } from '../types/navigation'
import { filterPlacesWithinCorridor, geodesicMilesToPolyline } from './corridor'
import { lineLengthMeters } from './polyline'
import {
  OFF_ROUTE_CONSECUTIVE,
  OFF_ROUTE_METERS,
  REROUTE_COOLDOWN_MS,
  createOffRouteTracker,
  observeOffRoute,
  projectOntoRoute,
  splitRouteAtLocation,
} from './tracking'

const origin: [number, number] = [-122.4194, 37.7749]
const destinationCoord: [number, number] = [-122.4194, 37.8049]
const route: [number, number][] = [origin, destinationCoord]

function placeAt(id: string, coordinate: { lng: number; lat: number }): Place {
  return { id, name: id, coordinate }
}

describe('GPS projection and remaining-route split', () => {
  it('projects a live GPS fix onto the route and advances progress', () => {
    const mid = { lng: -122.4194, lat: 37.7899 }
    const projection = projectOntoRoute(route, mid)
    expect(projection.offRouteMeters).toBeLessThan(5)
    expect(projection.progressMeters).toBeGreaterThan(1000)
    expect(projection.progressMeters).toBeLessThan(lineLengthMeters(route) - 1000)
    expect(projection.snapped.lat).toBeCloseTo(mid.lat, 4)
  })

  it('splits passed and remaining segments at the projected GPS position', () => {
    const mid = { lng: -122.41935, lat: 37.7899 }
    const split = splitRouteAtLocation(route, mid)
    expect(split.passed.length).toBeGreaterThanOrEqual(2)
    expect(split.remaining.length).toBeGreaterThanOrEqual(2)
    expect(split.passed[0][1]).toBeCloseTo(origin[1], 4)
    expect(split.remaining[split.remaining.length - 1][1]).toBeCloseTo(destinationCoord[1], 4)
    expect(split.remaining[0][1]).toBeGreaterThan(origin[1])
  })

  it('keeps the 1-mile corridor anchored to the remaining route ahead of GPS', () => {
    const mid = { lng: -122.4194, lat: 37.7899 }
    const { remaining } = splitRouteAtLocation(route, mid)
    const nearStart = placeAt('passed-gas', { lng: origin[0] + 0.002, lat: origin[1] })
    const nearEnd = placeAt('ahead-gas', {
      lng: destinationCoord[0] + 0.002,
      lat: destinationCoord[1],
    })

    expect(geodesicMilesToPolyline(nearStart.coordinate, route)).toBeLessThan(1)
    expect(geodesicMilesToPolyline(nearStart.coordinate, remaining)).toBeGreaterThan(1)
    expect(filterPlacesWithinCorridor([nearStart, nearEnd], remaining).map((match) => match.place.id)).toEqual([
      'ahead-gas',
    ])
  })
})

describe('off-route detection and debounce', () => {
  it('ignores a single GPS jitter spike and reroutes only after consecutive off-route readings', () => {
    const far = destination(point([-122.4194, 37.7899]), 80, 90, { units: 'meters' })
    const offRouteMeters = projectOntoRoute(route, {
      lng: far.geometry.coordinates[0],
      lat: far.geometry.coordinates[1],
    }).offRouteMeters
    expect(offRouteMeters).toBeGreaterThan(OFF_ROUTE_METERS)

    let tracker = createOffRouteTracker()
    for (let i = 0; i < OFF_ROUTE_CONSECUTIVE - 1; i += 1) {
      const step = observeOffRoute(tracker, offRouteMeters, 1000 + i, 8)
      tracker = step.tracker
      expect(step.shouldReroute).toBe(false)
    }

    const trigger = observeOffRoute(tracker, offRouteMeters, 2000, 8)
    expect(trigger.shouldReroute).toBe(true)
  })

  it('resets the consecutive counter when the driver returns to the route', () => {
    let tracker = createOffRouteTracker()
    tracker = observeOffRoute(tracker, 80, 1000, 6).tracker
    tracker = observeOffRoute(tracker, 12, 2000, 6).tracker
    expect(tracker.consecutive).toBe(0)
    const again = observeOffRoute(tracker, 80, 3000, 6)
    expect(again.shouldReroute).toBe(false)
    expect(again.tracker.consecutive).toBe(1)
  })

  it('does not treat low-accuracy readings as off-route and respects reroute cooldown', () => {
    let tracker = createOffRouteTracker()
    const inaccurate = observeOffRoute(tracker, 90, 1000, 80)
    expect(inaccurate.shouldReroute).toBe(false)
    expect(inaccurate.tracker.consecutive).toBe(0)

    for (let i = 0; i < OFF_ROUTE_CONSECUTIVE; i += 1) {
      const step = observeOffRoute(tracker, 90, 2000 + i, 7)
      tracker = step.tracker
      if (i === OFF_ROUTE_CONSECUTIVE - 1) expect(step.shouldReroute).toBe(true)
    }

    const reroutedAt = 2000 + OFF_ROUTE_CONSECUTIVE - 1
    for (let i = 0; i < OFF_ROUTE_CONSECUTIVE; i += 1) {
      const step = observeOffRoute(tracker, 90, reroutedAt + 1000 + i, 7)
      tracker = step.tracker
      expect(step.shouldReroute).toBe(false)
    }

    tracker = observeOffRoute(tracker, 8, reroutedAt + 2000, 7).tracker
    for (let i = 0; i < OFF_ROUTE_CONSECUTIVE; i += 1) {
      const step = observeOffRoute(tracker, 90, reroutedAt + REROUTE_COOLDOWN_MS + i, 7)
      tracker = step.tracker
      if (i === OFF_ROUTE_CONSECUTIVE - 1) expect(step.shouldReroute).toBe(true)
    }
  })
})
