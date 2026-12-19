import type { LngLat, Maneuver, RouteLeg, RoutePlan, RouteResult } from '../types/navigation'
import { formatManeuverInstruction } from '../geo/maneuvers'
import type { RouteRequest, RoutingProvider } from './types'
import { fetchJson } from './http'

type OsrmManeuver = {
  type: string
  modifier?: string
  location: [number, number]
}

type OsrmStep = {
  distance: number
  duration: number
  name: string
  maneuver: OsrmManeuver
  geometry: { coordinates: [number, number][] }
}

type OsrmLeg = {
  distance: number
  duration: number
  steps: OsrmStep[]
}

type OsrmRoute = {
  distance: number
  duration: number
  geometry: { coordinates: [number, number][] }
  legs: OsrmLeg[]
}

type OsrmResponse = {
  code: string
  routes?: OsrmRoute[]
  message?: string
}

function cacheKey(waypoints: LngLat[], alternatives: boolean): string {
  return `${alternatives ? 'alt' : 'one'}:${waypoints
    .map((point) => `${point.lng.toFixed(5)},${point.lat.toFixed(5)}`)
    .join(';')}`
}

function toManeuver(step: OsrmStep, index: number): Maneuver {
  return {
    id: `m-${index}-${step.maneuver.location.join(',')}`,
    instruction: formatManeuverInstruction(
      step.maneuver.type,
      step.maneuver.modifier,
      step.name,
    ),
    type: step.maneuver.type,
    modifier: step.maneuver.modifier,
    name: step.name,
    distanceMeters: step.distance,
    durationSeconds: step.duration,
    location: { lng: step.maneuver.location[0], lat: step.maneuver.location[1] },
  }
}

function toRoutePlan(route: OsrmRoute, waypoints: LngLat[], index: number): RoutePlan {
  const legs: RouteLeg[] = route.legs.map((leg, legIndex) => {
    const coordinates: [number, number][] = []
    const maneuvers: Maneuver[] = []
    leg.steps.forEach((step, stepIndex) => {
      maneuvers.push(toManeuver(step, legIndex * 100 + stepIndex))
      for (const coordinate of step.geometry.coordinates) {
        const prev = coordinates[coordinates.length - 1]
        if (!prev || prev[0] !== coordinate[0] || prev[1] !== coordinate[1]) {
          coordinates.push(coordinate)
        }
      }
    })
    return {
      distanceMeters: leg.distance,
      durationSeconds: leg.duration,
      coordinates,
      maneuvers,
    }
  })

  return {
    id: `route-${index}-${Math.round(route.duration)}-${Math.round(route.distance)}`,
    distanceMeters: route.distance,
    durationSeconds: route.duration,
    coordinates: route.geometry.coordinates,
    legs,
    waypoints,
  }
}

export class OsrmRoutingProvider implements RoutingProvider {
  readonly id = 'osrm-public'
  private readonly cache = new Map<string, RouteResult>()
  private readonly baseUrl: string

  constructor(baseUrl = '/api/osrm') {
    this.baseUrl = baseUrl
  }

  async route(request: RouteRequest): Promise<RouteResult> {
    if (request.waypoints.length < 2) {
      throw new Error('Routing requires at least an origin and destination')
    }

    const alternatives = Boolean(request.alternatives) && request.waypoints.length === 2
    const key = cacheKey(request.waypoints, alternatives)
    const cached = this.cache.get(key)
    if (cached) return cached

    const coords = request.waypoints
      .map((point) => `${point.lng},${point.lat}`)
      .join(';')
    const params = new URLSearchParams({
      overview: 'full',
      geometries: 'geojson',
      steps: 'true',
      alternatives: alternatives ? 'true' : 'false',
    })
    const url = `${this.baseUrl}/route/v1/driving/${coords}?${params.toString()}`
    const payload = await fetchJson<OsrmResponse>(url, { signal: request.signal }, 15000)
    if (payload.code !== 'Ok' || !payload.routes?.length) {
      throw new Error(payload.message || 'No driving route found')
    }

    const result: RouteResult = {
      routes: payload.routes.slice(0, 3).map((route, index) =>
        toRoutePlan(route, request.waypoints, index),
      ),
    }
    this.cache.set(key, result)
    return result
  }
}
