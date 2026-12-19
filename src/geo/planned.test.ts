import { describe, expect, it } from 'vitest'
import type { Place, WaypointStop } from '../types/navigation'
import {
  applyStopInsertion,
  chooseLeastDetourInsertion,
  remainingWaypoints,
} from './detour'
import {
  filledPlannedStops,
  movePlannedLocation,
  plannedRouteKey,
  plannedRouteSummary,
  plannedRouteWaypoints,
  removePlannedLocation,
  type PlannedLocation,
} from './planned'

const origin: Place = {
  id: 'origin',
  name: 'Harbor Market',
  coordinate: { lng: -122.4075, lat: 37.7879 },
}
const viaA: Place = {
  id: 'via-a',
  name: 'Alamo Square',
  coordinate: { lng: -122.4346, lat: 37.7763 },
}
const viaB: Place = {
  id: 'via-b',
  name: 'Golden Gate Park',
  coordinate: { lng: -122.4862, lat: 37.7694 },
}
const destination: Place = {
  id: 'dest',
  name: 'Cedar Gardens',
  coordinate: { lng: -122.4862, lat: 37.7694 },
}

function planned(id: string, place: Place | null, query = place?.name ?? ''): PlannedLocation {
  return { id, query, place }
}

describe('multi-location route setup', () => {
  it('builds origin → planned locations → destination and ignores empty rows', () => {
    const rows = [planned('1', viaA), planned('draft', null, 'cof'), planned('2', viaB)]
    expect(plannedRouteWaypoints(origin.coordinate, rows, destination.coordinate)).toEqual([
      origin.coordinate,
      viaA.coordinate,
      viaB.coordinate,
      destination.coordinate,
    ])
    expect(filledPlannedStops(rows).map((stop) => stop.place.id)).toEqual(['via-a', 'via-b'])
    expect(plannedRouteSummary(origin.name, rows, destination.name)).toBe(
      'Harbor Market → Alamo Square → Golden Gate Park → Cedar Gardens',
    )
    expect(plannedRouteKey(origin, rows, destination)).toBe('origin>via-a|via-b>dest')
  })

  it('reorders and removes planned locations without dropping the others', () => {
    const rows = [planned('1', viaA), planned('2', viaB)]
    const reordered = movePlannedLocation(rows, 0, 1)
    expect(reordered.map((row) => row.place?.id)).toEqual(['via-b', 'via-a'])
    expect(plannedRouteWaypoints(origin.coordinate, reordered, destination.coordinate)[1]).toEqual(
      viaB.coordinate,
    )

    const removed = removePlannedLocation(reordered, 1)
    expect(removed.map((row) => row.place?.id)).toEqual(['via-b'])
    expect(plannedRouteWaypoints(origin.coordinate, removed, destination.coordinate)).toEqual([
      origin.coordinate,
      viaB.coordinate,
      destination.coordinate,
    ])
  })
})

describe('Add Stop insertion on a multi-location route', () => {
  it('inserts a corridor stop into the least-detour leg and preserves planned order', async () => {
    const plannedStops: WaypointStop[] = [
      { id: 'a', completed: false, place: viaA },
      { id: 'b', completed: false, place: viaB },
    ]
    const remaining = remainingWaypoints(origin.coordinate, plannedStops, destination.coordinate)
    const candidate = { lng: -122.45, lat: 37.77 }

    const durationFor = async (waypoints: { lng: number; lat: number }[]) => {
      const key = waypoints.map((item) => `${item.lng},${item.lat}`).join('|')
      const base = `${origin.coordinate.lng},${origin.coordinate.lat}|${viaA.coordinate.lng},${viaA.coordinate.lat}|${viaB.coordinate.lng},${viaB.coordinate.lat}|${destination.coordinate.lng},${destination.coordinate.lat}`
      if (key === base) return 900
      if (
        key ===
        `${origin.coordinate.lng},${origin.coordinate.lat}|${candidate.lng},${candidate.lat}|${viaA.coordinate.lng},${viaA.coordinate.lat}|${viaB.coordinate.lng},${viaB.coordinate.lat}|${destination.coordinate.lng},${destination.coordinate.lat}`
      ) {
        return 980
      }
      if (
        key ===
        `${origin.coordinate.lng},${origin.coordinate.lat}|${viaA.coordinate.lng},${viaA.coordinate.lat}|${candidate.lng},${candidate.lat}|${viaB.coordinate.lng},${viaB.coordinate.lat}|${destination.coordinate.lng},${destination.coordinate.lat}`
      ) {
        return 930
      }
      if (
        key ===
        `${origin.coordinate.lng},${origin.coordinate.lat}|${viaA.coordinate.lng},${viaA.coordinate.lat}|${viaB.coordinate.lng},${viaB.coordinate.lat}|${candidate.lng},${candidate.lat}|${destination.coordinate.lng},${destination.coordinate.lat}`
      ) {
        return 990
      }
      return 9999
    }

    const choice = await chooseLeastDetourInsertion(remaining, candidate, durationFor, 900)
    expect(choice.insertIndex).toBe(2)
    expect(choice.addedSeconds).toBe(30)

    const inserted = applyStopInsertion(
      plannedStops,
      { id: 'cafe', name: 'Corridor Cafe', coordinate: candidate },
      choice.insertIndex,
    )
    expect(inserted.map((stop) => stop.place.id)).toEqual(['via-a', 'cafe', 'via-b'])
    expect(remainingWaypoints(origin.coordinate, inserted, destination.coordinate)).toEqual([
      origin.coordinate,
      viaA.coordinate,
      candidate,
      viaB.coordinate,
      destination.coordinate,
    ])
  })
})
