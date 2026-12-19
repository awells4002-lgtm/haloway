import type { LngLat, Place, WaypointStop } from '../types/navigation'
import { remainingWaypoints } from './detour'

export type PlannedLocation = {
  id: string
  query: string
  place: Place | null
}

export function createPlannedLocation(): PlannedLocation {
  return {
    id: `planned-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    query: '',
    place: null,
  }
}

export function filledPlannedStops(planned: PlannedLocation[]): WaypointStop[] {
  return planned
    .filter((item): item is PlannedLocation & { place: Place } => Boolean(item.place))
    .map((item) => ({
      id: item.id,
      place: item.place,
      completed: false,
    }))
}

export function plannedFromStops(stops: WaypointStop[]): PlannedLocation[] {
  return stops
    .filter((stop) => !stop.completed)
    .map((stop) => ({
      id: stop.id,
      query: stop.place.name,
      place: stop.place,
    }))
}

export function plannedRouteWaypoints(
  origin: LngLat,
  planned: PlannedLocation[],
  destination: LngLat,
): LngLat[] {
  return remainingWaypoints(origin, filledPlannedStops(planned), destination)
}

export function plannedRouteKey(
  origin: Place | null,
  planned: PlannedLocation[],
  destination: Place | null,
): string {
  const vias = filledPlannedStops(planned)
    .map((stop) => stop.place.id)
    .join('|')
  return `${origin?.id ?? ''}>${vias}>${destination?.id ?? ''}`
}

export function movePlannedLocation<T>(items: T[], index: number, direction: -1 | 1): T[] {
  const nextIndex = index + direction
  if (index < 0 || nextIndex < 0 || index >= items.length || nextIndex >= items.length) {
    return items
  }
  const next = items.slice()
  ;[next[index], next[nextIndex]] = [next[nextIndex], next[index]]
  return next
}

export function removePlannedLocation<T>(items: T[], index: number): T[] {
  return items.filter((_, itemIndex) => itemIndex !== index)
}

export function plannedRouteSummary(
  originName: string | undefined,
  planned: PlannedLocation[],
  destinationName: string | undefined,
): string {
  const vias = filledPlannedStops(planned).map((stop) => stop.place.name)
  return [originName, ...vias, destinationName].filter(Boolean).join(' → ')
}
