import { bbox, buffer, lineSliceAlong, point, pointToLineDistance } from '@turf/turf'
import type { Feature, LineString, Polygon, MultiPolygon } from 'geojson'
import type { CorridorMatch, LngLat, Place } from '../types/navigation'
import {
  asLine,
  lineLengthMeters,
  nearestProgressMeters,
  remainingCoordinates,
  toCoord,
} from './polyline'

export const CORRIDOR_MILES = 1
export const STOP_WINDOW_START_MILES = 0.5
export const STOP_WINDOW_END_MILES = 5
export const METERS_PER_MILE = 1609.344
export const SHORT_ROUTE_EMPTY_MESSAGE = 'Less than 0.5 mi left on your route'
export const FULL_ROUTE_LABEL = '≤ 1 mi off route · full remaining route'
const BOUNDARY_EPSILON_MILES = 1e-6

export type StopSearchMode = 'ahead' | 'full'

export type StopSearchWindow = {
  remainingMiles: number
  startMiles: number
  endMiles: number
  coordinates: [number, number][]
  searchable: boolean
}

export type StopSearchSegment = {
  mode: StopSearchMode
  remainingMiles: number
  coordinates: [number, number][]
  searchable: boolean
  label: string
}

export function isWithinCorridor(
  distanceMiles: number,
  maxMiles: number = CORRIDOR_MILES,
): boolean {
  return distanceMiles <= maxMiles + BOUNDARY_EPSILON_MILES
}

export function geodesicMilesToPolyline(
  location: LngLat,
  coordinates: [number, number][],
): number {
  if (coordinates.length === 0) return Number.POSITIVE_INFINITY
  return pointToLineDistance(point(toCoord(location)), asLine(coordinates), {
    units: 'miles',
  })
}

export function remainingRouteCoordinates(
  fullCoordinates: [number, number][],
  progressMeters: number,
): [number, number][] {
  return remainingCoordinates(fullCoordinates, progressMeters)
}

export function remainingLengthMiles(remainingPolyline: [number, number][]): number {
  if (remainingPolyline.length < 2) return 0
  return lineLengthMeters(remainingPolyline) / METERS_PER_MILE
}

export function stopSearchWindow(remainingPolyline: [number, number][]): StopSearchWindow {
  const remainingMiles = remainingLengthMiles(remainingPolyline)
  const endMiles = Math.min(STOP_WINDOW_END_MILES, remainingMiles)
  const searchable =
    remainingPolyline.length >= 2 && remainingMiles > STOP_WINDOW_START_MILES + BOUNDARY_EPSILON_MILES

  if (!searchable) {
    return {
      remainingMiles,
      startMiles: STOP_WINDOW_START_MILES,
      endMiles,
      coordinates: [],
      searchable: false,
    }
  }

  const sliced = lineSliceAlong(asLine(remainingPolyline), STOP_WINDOW_START_MILES, endMiles, {
    units: 'miles',
  })
  const coordinates = sliced.geometry.coordinates as [number, number][]
  return {
    remainingMiles,
    startMiles: STOP_WINDOW_START_MILES,
    endMiles,
    coordinates: coordinates.length >= 2 ? coordinates : [],
    searchable: coordinates.length >= 2,
  }
}

export function stopWindowLabel(remainingMiles: number): string {
  if (remainingMiles <= STOP_WINDOW_START_MILES + BOUNDARY_EPSILON_MILES) {
    return SHORT_ROUTE_EMPTY_MESSAGE
  }
  const endMiles = Math.min(STOP_WINDOW_END_MILES, remainingMiles)
  const endText =
    remainingMiles + BOUNDARY_EPSILON_MILES >= STOP_WINDOW_END_MILES ? '5' : endMiles.toFixed(1)
  return `≤ 1 mi off route · 0.5–${endText} mi ahead`
}

export function stopSearchSegment(
  remainingPolyline: [number, number][],
  mode: StopSearchMode,
): StopSearchSegment {
  const remainingMiles = remainingLengthMiles(remainingPolyline)
  if (mode === 'full') {
    const searchable = remainingPolyline.length >= 2 && remainingMiles > BOUNDARY_EPSILON_MILES
    return {
      mode,
      remainingMiles,
      coordinates: searchable ? remainingPolyline : [],
      searchable,
      label: FULL_ROUTE_LABEL,
    }
  }

  const window = stopSearchWindow(remainingPolyline)
  return {
    mode,
    remainingMiles,
    coordinates: window.coordinates,
    searchable: window.searchable,
    label: stopWindowLabel(remainingMiles),
  }
}

export function filterPlacesWithinStopWindow(
  places: Place[],
  remainingPolyline: [number, number][],
  maxMiles: number = CORRIDOR_MILES,
): CorridorMatch[] {
  const window = stopSearchWindow(remainingPolyline)
  if (!window.searchable) return []

  const matches: CorridorMatch[] = []
  for (const place of places) {
    const alongMiles = nearestProgressMeters(remainingPolyline, place.coordinate) / METERS_PER_MILE
    if (alongMiles + BOUNDARY_EPSILON_MILES < window.startMiles) continue
    if (alongMiles - BOUNDARY_EPSILON_MILES > window.endMiles) continue
    const offRouteMiles = geodesicMilesToPolyline(place.coordinate, window.coordinates)
    if (isWithinCorridor(offRouteMiles, maxMiles)) {
      matches.push({ place, offRouteMiles })
    }
  }
  return matches
}

export function filterPlacesForStopSearch(
  places: Place[],
  remainingPolyline: [number, number][],
  mode: StopSearchMode,
  maxMiles: number = CORRIDOR_MILES,
): CorridorMatch[] {
  if (mode === 'full') {
    return filterPlacesWithinCorridor(places, remainingPolyline, maxMiles)
  }
  return filterPlacesWithinStopWindow(places, remainingPolyline, maxMiles)
}

export function filterPlacesWithinCorridor(
  places: Place[],
  remainingPolyline: [number, number][],
  maxMiles: number = CORRIDOR_MILES,
): CorridorMatch[] {
  const matches: CorridorMatch[] = []
  for (const place of places) {
    const offRouteMiles = geodesicMilesToPolyline(place.coordinate, remainingPolyline)
    if (isWithinCorridor(offRouteMiles, maxMiles)) {
      matches.push({ place, offRouteMiles })
    }
  }
  return matches
}

export function corridorEmptyMessage(query: string): string {
  const trimmed = query.trim()
  if (!trimmed) return 'No matches within 1 mile of your route'
  return `No ${trimmed} within 1 mile of your route`
}

export function corridorHalo(
  remainingPolyline: [number, number][],
): Feature<Polygon | MultiPolygon> | null {
  if (remainingPolyline.length === 0) return null
  const buffered = buffer(asLine(remainingPolyline), CORRIDOR_MILES, {
    units: 'miles',
    steps: 16,
  })
  return buffered ?? null
}

export type BBox = {
  south: number
  west: number
  north: number
  east: number
}

function padBBox(box: BBox, padMiles: number): BBox {
  const latPad = padMiles / 69
  const midLat = (box.south + box.north) / 2
  const lngPad = padMiles / Math.max(Math.cos((midLat * Math.PI) / 180) * 69, 0.2)
  return {
    south: box.south - latPad,
    west: box.west - lngPad,
    north: box.north + latPad,
    east: box.east + lngPad,
  }
}

export function boundingBoxForLine(
  coordinates: [number, number][],
  padMiles = CORRIDOR_MILES,
): BBox {
  const [west, south, east, north] = bbox(asLine(coordinates) as Feature<LineString>)
  return padBBox({ west, south, east, north }, padMiles)
}

export function chunkRouteBoundingBoxes(
  coordinates: [number, number][],
  chunkMiles = 8,
): BBox[] {
  if (coordinates.length < 2) {
    return [boundingBoxForLine(coordinates)]
  }

  const boxes: BBox[] = []
  let chunk: [number, number][] = [coordinates[0]]
  let chunkMeters = 0
  const chunkLimit = chunkMiles * 1609.344

  for (let i = 1; i < coordinates.length; i += 1) {
    const prev = coordinates[i - 1]
    const next = coordinates[i]
    chunk.push(next)
    const dx = (next[0] - prev[0]) * Math.cos((prev[1] * Math.PI) / 180) * 69.172
    const dy = (next[1] - prev[1]) * 69.172
    chunkMeters += Math.hypot(dx, dy) * 1609.344
    if (chunkMeters >= chunkLimit) {
      boxes.push(boundingBoxForLine(chunk))
      chunk = [next]
      chunkMeters = 0
    }
  }

  if (chunk.length >= 2) {
    boxes.push(boundingBoxForLine(chunk))
  } else if (boxes.length === 0) {
    boxes.push(boundingBoxForLine(coordinates))
  }

  return boxes
}
