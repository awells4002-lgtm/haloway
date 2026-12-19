import { nearestPointOnLine, point, pointToLineDistance } from '@turf/turf'
import type { LngLat } from '../types/navigation'
import {
  asLine,
  passedCoordinates,
  remainingCoordinates,
  toCoord,
  toLngLat,
} from './polyline'

export const OFF_ROUTE_METERS = 58
export const OFF_ROUTE_CONSECUTIVE = 3
export const REROUTE_COOLDOWN_MS = 15000

export type RouteProjection = {
  progressMeters: number
  snapped: LngLat
  offRouteMeters: number
}

export type OffRouteTracker = {
  consecutive: number
  lastRerouteAt: number
}

export function createOffRouteTracker(): OffRouteTracker {
  return { consecutive: 0, lastRerouteAt: 0 }
}

export function projectOntoRoute(
  coordinates: [number, number][],
  location: LngLat,
): RouteProjection {
  if (coordinates.length < 2) {
    return {
      progressMeters: 0,
      snapped: location,
      offRouteMeters: 0,
    }
  }

  const line = asLine(coordinates)
  const here = point(toCoord(location))
  const snapped = nearestPointOnLine(line, here, { units: 'meters' })
  return {
    progressMeters: snapped.properties.location ?? 0,
    snapped: toLngLat(snapped.geometry.coordinates as [number, number]),
    offRouteMeters: pointToLineDistance(here, line, { units: 'meters' }),
  }
}

export function splitRouteAtLocation(
  coordinates: [number, number][],
  location: LngLat,
): {
  projection: RouteProjection
  passed: [number, number][]
  remaining: [number, number][]
} {
  const projection = projectOntoRoute(coordinates, location)
  return {
    projection,
    passed: passedCoordinates(coordinates, projection.progressMeters),
    remaining: remainingCoordinates(coordinates, projection.progressMeters),
  }
}

export function isHeadingValid(heading: number | null | undefined): heading is number {
  return typeof heading === 'number' && Number.isFinite(heading) && heading >= 0 && heading <= 360
}

export function observeOffRoute(
  tracker: OffRouteTracker,
  offRouteMeters: number,
  now: number,
  accuracyMeters?: number | null,
): { tracker: OffRouteTracker; shouldReroute: boolean } {
  if (accuracyMeters != null && accuracyMeters > OFF_ROUTE_METERS) {
    return { tracker, shouldReroute: false }
  }

  if (offRouteMeters <= OFF_ROUTE_METERS) {
    return {
      tracker: { ...tracker, consecutive: 0 },
      shouldReroute: false,
    }
  }

  const consecutive = tracker.consecutive + 1
  const cooledDown =
    tracker.lastRerouteAt === 0 || now - tracker.lastRerouteAt >= REROUTE_COOLDOWN_MS
  if (consecutive >= OFF_ROUTE_CONSECUTIVE && cooledDown) {
    return {
      tracker: { consecutive: 0, lastRerouteAt: now },
      shouldReroute: true,
    }
  }

  return {
    tracker: { ...tracker, consecutive },
    shouldReroute: false,
  }
}
