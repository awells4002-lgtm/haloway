import { along as alongLine, destination, lineString, point } from '@turf/turf'
import { describe, expect, it } from 'vitest'
import type { Place, WaypointStop } from '../types/navigation'
import {
  CORRIDOR_MILES,
  FULL_ROUTE_LABEL,
  SHORT_ROUTE_EMPTY_MESSAGE,
  STOP_WINDOW_END_MILES,
  STOP_WINDOW_START_MILES,
  corridorEmptyMessage,
  filterPlacesWithinCorridor,
  filterPlacesForStopSearch,
  filterPlacesWithinStopWindow,
  geodesicMilesToPolyline,
  isWithinCorridor,
  remainingLengthMiles,
  remainingRouteCoordinates,
  stopSearchSegment,
  stopSearchWindow,
  stopWindowLabel,
} from './corridor'
import {
  applyStopInsertion,
  chooseLeastDetourInsertion,
  remainingWaypoints,
  sortByAddedDrivingTime,
} from './detour'
import { lineLengthMeters, remainingCoordinates } from './polyline'

const origin: [number, number] = [-122.4194, 37.7749]
const destinationCoord: [number, number] = [-122.4194, 37.8049]
const route: [number, number][] = [origin, destinationCoord]

function placeAt(id: string, coordinate: { lng: number; lat: number }): Place {
  return { id, name: id, coordinate }
}

describe('1-mile geodesic corridor filter', () => {
  it('includes a point at the exact 1.0 mile boundary and excludes anything beyond', () => {
    expect(isWithinCorridor(1)).toBe(true)
    expect(isWithinCorridor(1.0)).toBe(true)
    expect(isWithinCorridor(CORRIDOR_MILES)).toBe(true)
    expect(isWithinCorridor(1.0001)).toBe(false)
    expect(isWithinCorridor(1.01)).toBe(false)
  })

  it('includes a POI whose geodesic distance is at most 1.0 mile and excludes a farther POI', () => {
    const mid: [number, number] = [-122.4194, 37.7899]
    const inside = destination(point(mid), 0.99, 90, { units: 'miles' })
    const outside = destination(point(mid), 1.05, 90, { units: 'miles' })
    const insidePlace = placeAt('inside', {
      lng: inside.geometry.coordinates[0],
      lat: inside.geometry.coordinates[1],
    })
    const outsidePlace = placeAt('outside', {
      lng: outside.geometry.coordinates[0],
      lat: outside.geometry.coordinates[1],
    })

    const insideMiles = geodesicMilesToPolyline(insidePlace.coordinate, route)
    const outsideMiles = geodesicMilesToPolyline(outsidePlace.coordinate, route)
    expect(insideMiles).toBeLessThanOrEqual(1)
    expect(outsideMiles).toBeGreaterThan(1)

    const matches = filterPlacesWithinCorridor([insidePlace, outsidePlace], route)
    expect(matches.map((match) => match.place.id)).toEqual(['inside'])
  })

  it('trims the remaining route so POIs beside a passed segment are excluded', () => {
    const total = lineLengthMeters(route)
    const remaining = remainingRouteCoordinates(route, total * 0.7)
    const nearStart = placeAt('passed-gas', { lng: origin[0] + 0.002, lat: origin[1] })
    const nearEnd = placeAt('ahead-gas', {
      lng: destinationCoord[0] + 0.002,
      lat: destinationCoord[1],
    })

    expect(geodesicMilesToPolyline(nearStart.coordinate, route)).toBeLessThan(1)
    expect(geodesicMilesToPolyline(nearStart.coordinate, remaining)).toBeGreaterThan(1)

    const matches = filterPlacesWithinCorridor([nearStart, nearEnd], remaining)
    expect(matches.map((match) => match.place.id)).toEqual(['ahead-gas'])
    expect(remainingCoordinates(route, total * 0.7)[0][1]).toBeGreaterThan(origin[1])
  })
})

describe('least-detour ranking and insertion', () => {
  it('sorts stop results by lowest added driving time', () => {
    const ranked = sortByAddedDrivingTime([
      {
        place: placeAt('slow', { lng: -122.41, lat: 37.78 }),
        offRouteMiles: 0.2,
        addedSeconds: 480,
        insertIndex: 1,
      },
      {
        place: placeAt('fast', { lng: -122.42, lat: 37.79 }),
        offRouteMiles: 0.8,
        addedSeconds: 90,
        insertIndex: 1,
      },
      {
        place: placeAt('mid', { lng: -122.43, lat: 37.8 }),
        offRouteMiles: 0.1,
        addedSeconds: 180,
        insertIndex: 2,
      },
    ])
    expect(ranked.map((stop) => stop.place.id)).toEqual(['fast', 'mid', 'slow'])
  })

  it('inserts a stop on the remaining leg that adds the least driving time', async () => {
    const current = { lng: -122.42, lat: 37.77 }
    const stopA = { lng: -122.41, lat: 37.78 }
    const dest = { lng: -122.4, lat: 37.8 }
    const remaining = [current, stopA, dest]
    const candidate = { lng: -122.405, lat: 37.79 }

    const durationFor = async (waypoints: { lng: number; lat: number }[]) => {
      const key = waypoints.map((item) => `${item.lng},${item.lat}`).join('|')
      if (key === `${current.lng},${current.lat}|${stopA.lng},${stopA.lat}|${dest.lng},${dest.lat}`) {
        return 600
      }
      if (
        key ===
        `${current.lng},${current.lat}|${candidate.lng},${candidate.lat}|${stopA.lng},${stopA.lat}|${dest.lng},${dest.lat}`
      ) {
        return 780
      }
      if (
        key ===
        `${current.lng},${current.lat}|${stopA.lng},${stopA.lat}|${candidate.lng},${candidate.lat}|${dest.lng},${dest.lat}`
      ) {
        return 640
      }
      return 9999
    }

    const choice = await chooseLeastDetourInsertion(remaining, candidate, durationFor, 600)
    expect(choice.insertIndex).toBe(2)
    expect(choice.addedSeconds).toBe(40)
  })

  it('never inserts a new stop before a completed stop', () => {
    const completed: WaypointStop = {
      id: 'done',
      completed: true,
      place: placeAt('done', { lng: -122.41, lat: 37.78 }),
    }
    const upcoming: WaypointStop = {
      id: 'later',
      completed: false,
      place: placeAt('later', { lng: -122.4, lat: 37.8 }),
    }
    const inserted = applyStopInsertion(
      [completed, upcoming],
      placeAt('new', { lng: -122.405, lat: 37.79 }),
      1,
    )
    expect(inserted.map((stop) => stop.place.id)).toEqual(['done', 'new', 'later'])
    expect(inserted[0].completed).toBe(true)

    const remaining = remainingWaypoints(
      { lng: -122.42, lat: 37.77 },
      inserted,
      { lng: -122.39, lat: 37.81 },
    )
    expect(remaining).toHaveLength(4)
    expect(remaining[1]).toEqual({ lng: -122.405, lat: 37.79 })
  })
})

describe('0.5–5.0 mile stop search window', () => {
  const longOrigin: [number, number] = [-122.4194, 37.7]
  const longDestination: [number, number] = [-122.4194, 37.82]
  const longRoute: [number, number][] = [longOrigin, longDestination]

  function placeAlong(id: string, milesAhead: number, offsetMiles = 0.15): Place {
    const onRoute = alongLine(lineString(longRoute), milesAhead, { units: 'miles' })
    const offset = destination(point(onRoute.geometry.coordinates), offsetMiles, 90, {
      units: 'miles',
    })
    return placeAt(id, {
      lng: offset.geometry.coordinates[0],
      lat: offset.geometry.coordinates[1],
    })
  }

  it('slices the remaining route to the upcoming 0.5–5.0 mile window', () => {
    expect(remainingLengthMiles(longRoute)).toBeGreaterThan(STOP_WINDOW_END_MILES)
    const window = stopSearchWindow(longRoute)
    expect(window.searchable).toBe(true)
    expect(window.startMiles).toBe(STOP_WINDOW_START_MILES)
    expect(window.endMiles).toBe(STOP_WINDOW_END_MILES)
    expect(remainingLengthMiles(window.coordinates)).toBeGreaterThan(4.4)
    expect(remainingLengthMiles(window.coordinates)).toBeLessThan(4.6)

    const start = alongLine(lineString(longRoute), STOP_WINDOW_START_MILES, { units: 'miles' })
    const end = alongLine(lineString(longRoute), STOP_WINDOW_END_MILES, { units: 'miles' })
    expect(window.coordinates[0][1]).toBeCloseTo(start.geometry.coordinates[1], 4)
    expect(window.coordinates[window.coordinates.length - 1][1]).toBeCloseTo(
      end.geometry.coordinates[1],
      4,
    )
    expect(stopWindowLabel(window.remainingMiles)).toBe('≤ 1 mi off route · 0.5–5 mi ahead')
  })

  it('excludes POIs less than 0.5 mi ahead and more than 5.0 mi ahead, including end-cap leaks', () => {
    const tooClose = placeAlong('too-close', 0.2)
    const inWindow = placeAlong('in-window', 2.4)
    const tooFar = placeAlong('too-far', 6.1)
    const beforeCap = placeAlong('before-cap', 0.15, 0.2)
    const afterCap = placeAlong('after-cap', 5.45, 0.2)

    expect(geodesicMilesToPolyline(beforeCap.coordinate, stopSearchWindow(longRoute).coordinates)).toBeLessThan(1)
    expect(geodesicMilesToPolyline(afterCap.coordinate, stopSearchWindow(longRoute).coordinates)).toBeLessThan(1)

    const matches = filterPlacesWithinStopWindow(
      [tooClose, inWindow, tooFar, beforeCap, afterCap],
      longRoute,
    )
    expect(matches.map((match) => match.place.id)).toEqual(['in-window'])
  })

  it('clamps the window to the destination when 0.5 < remaining < 5.0 miles', () => {
    const remaining = remainingRouteCoordinates(longRoute, lineLengthMeters(longRoute) - 2.3 * 1609.344)
    const remainingMiles = remainingLengthMiles(remaining)
    expect(remainingMiles).toBeGreaterThan(2.2)
    expect(remainingMiles).toBeLessThan(2.4)

    const window = stopSearchWindow(remaining)
    expect(window.searchable).toBe(true)
    expect(window.startMiles).toBe(0.5)
    expect(window.endMiles).toBeCloseTo(remainingMiles, 5)
    expect(stopWindowLabel(remainingMiles)).toBe(
      `≤ 1 mi off route · 0.5–${remainingMiles.toFixed(1)} mi ahead`,
    )

    const nearEnd = placeAlong('near-end', remainingLengthMiles(longRoute) - 0.2)
    const tooClose = placeAlong('too-close', remainingLengthMiles(longRoute) - remainingMiles + 0.2)
    const matches = filterPlacesWithinStopWindow([nearEnd, tooClose], remaining)
    expect(matches.map((match) => match.place.id)).toEqual(['near-end'])
  })

  it('skips the search window and uses the short-route empty state at or below 0.5 mi', () => {
    const remaining = remainingRouteCoordinates(longRoute, lineLengthMeters(longRoute) - 0.4 * 1609.344)
    expect(remainingLengthMiles(remaining)).toBeLessThanOrEqual(0.5)
    const window = stopSearchWindow(remaining)
    expect(window.searchable).toBe(false)
    expect(window.coordinates).toEqual([])
    expect(stopWindowLabel(remainingLengthMiles(remaining))).toBe(SHORT_ROUTE_EMPTY_MESSAGE)
    expect(filterPlacesWithinStopWindow([placeAlong('anywhere', 0.2)], remaining)).toEqual([])
    expect(SHORT_ROUTE_EMPTY_MESSAGE).toBe('Less than 0.5 mi left on your route')
  })

  it('lets Full route keep nearby and far-ahead stops that the 0.5–5 mi window excludes', () => {
    const tooClose = placeAlong('too-close', 0.2)
    const inWindow = placeAlong('in-window', 2.4)
    const tooFar = placeAlong('too-far', 6.1)
    const offRoute = placeAlong('off-route', 2.4, 1.2)

    const ahead = filterPlacesForStopSearch(
      [tooClose, inWindow, tooFar, offRoute],
      longRoute,
      'ahead',
    )
    const full = filterPlacesForStopSearch(
      [tooClose, inWindow, tooFar, offRoute],
      longRoute,
      'full',
    )

    expect(ahead.map((match) => match.place.id)).toEqual(['in-window'])
    expect(full.map((match) => match.place.id)).toEqual(['too-close', 'in-window', 'too-far'])
    expect(stopSearchSegment(longRoute, 'ahead').label).toBe('≤ 1 mi off route · 0.5–5 mi ahead')
    expect(stopSearchSegment(longRoute, 'full').label).toBe(FULL_ROUTE_LABEL)
    expect(stopSearchSegment(longRoute, 'full').coordinates).toEqual(longRoute)
  })

  it('keeps the 1-mile corridor along every leg of a multi-location remaining route', () => {
    const multiLeg: [number, number][] = [
      [-122.42, 37.77],
      [-122.42, 37.8],
      [-122.39, 37.8],
    ]
    const nearSecondLeg = placeAt('second-leg', { lng: -122.405, lat: 37.806 })
    const farFromBothLegs = placeAt('far', { lng: -122.36, lat: 37.83 })
    const matches = filterPlacesForStopSearch(
      [nearSecondLeg, farFromBothLegs],
      multiLeg,
      'full',
    )
    expect(matches.map((match) => match.place.id)).toEqual(['second-leg'])
    expect(geodesicMilesToPolyline(nearSecondLeg.coordinate, multiLeg)).toBeLessThanOrEqual(1)
    expect(geodesicMilesToPolyline(farFromBothLegs.coordinate, multiLeg)).toBeGreaterThan(1)
  })

  it('still searches the remaining route in Full route mode when 0.5 mi or less remains', () => {
    const remaining = remainingRouteCoordinates(longRoute, lineLengthMeters(longRoute) - 0.4 * 1609.344)
    const nearDestination = placeAlong('near-destination', remainingLengthMiles(longRoute) - 0.15)
    expect(stopSearchSegment(remaining, 'ahead').searchable).toBe(false)
    expect(stopSearchSegment(remaining, 'full').searchable).toBe(true)
    expect(filterPlacesForStopSearch([nearDestination], remaining, 'ahead')).toEqual([])
    expect(
      filterPlacesForStopSearch([nearDestination], remaining, 'full').map((match) => match.place.id),
    ).toEqual(['near-destination'])
  })
})

describe('strict empty state', () => {
  it('uses the required empty-state copy and never implies a wider radius', () => {
    expect(corridorEmptyMessage('Coffee')).toBe('No Coffee within 1 mile of your route')
    expect(corridorEmptyMessage('  gas  ')).toBe('No gas within 1 mile of your route')
    expect(corridorEmptyMessage('')).toBe('No matches within 1 mile of your route')
    expect(corridorEmptyMessage('Coffee')).not.toMatch(/2 mile|expand|nearby area/i)
  })
})
