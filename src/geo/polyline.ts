import {
  along,
  length,
  lineSliceAlong,
  lineString,
  nearestPointOnLine,
  point,
} from '@turf/turf'
import type { Feature, LineString } from 'geojson'
import type { LngLat } from '../types/navigation'

export function toLngLat(coordinate: [number, number]): LngLat {
  return { lng: coordinate[0], lat: coordinate[1] }
}

export function toCoord(value: LngLat): [number, number] {
  return [value.lng, value.lat]
}

export function asLine(coordinates: [number, number][]): Feature<LineString> {
  if (coordinates.length === 0) {
    return lineString([
      [0, 0],
      [0, 0],
    ])
  }
  if (coordinates.length === 1) {
    return lineString([coordinates[0], coordinates[0]])
  }
  return lineString(coordinates)
}

export function lineLengthMeters(coordinates: [number, number][]): number {
  if (coordinates.length < 2) return 0
  return length(asLine(coordinates), { units: 'meters' })
}

export function clampProgress(coordinates: [number, number][], progressMeters: number): number {
  const total = lineLengthMeters(coordinates)
  if (total <= 0) return 0
  return Math.min(Math.max(progressMeters, 0), total)
}

export function positionAlong(
  coordinates: [number, number][],
  progressMeters: number,
): LngLat {
  const line = asLine(coordinates)
  const total = lineLengthMeters(coordinates)
  const clamped = clampProgress(coordinates, progressMeters)
  if (total <= 0) {
    return toLngLat(coordinates[0] ?? [0, 0])
  }
  const located = along(line, clamped, { units: 'meters' })
  return toLngLat(located.geometry.coordinates as [number, number])
}

export function sliceLine(
  coordinates: [number, number][],
  startMeters: number,
  endMeters: number,
): [number, number][] {
  const total = lineLengthMeters(coordinates)
  if (coordinates.length < 2 || total <= 0) {
    const fallback = coordinates[coordinates.length - 1] ?? [0, 0]
    return [fallback, fallback]
  }

  const start = Math.min(Math.max(startMeters, 0), total)
  const end = Math.min(Math.max(endMeters, 0), total)
  if (end - start < 1) {
    const tip = positionAlong(coordinates, end)
    const coord = toCoord(tip)
    return [coord, coord]
  }

  const sliced = lineSliceAlong(asLine(coordinates), start, end, { units: 'meters' })
  const next = sliced.geometry.coordinates as [number, number][]
  if (next.length >= 2) return next
  const tip = positionAlong(coordinates, end)
  const coord = toCoord(tip)
  return [coord, coord]
}

export function remainingCoordinates(
  coordinates: [number, number][],
  progressMeters: number,
): [number, number][] {
  const total = lineLengthMeters(coordinates)
  return sliceLine(coordinates, clampProgress(coordinates, progressMeters), total)
}

export function passedCoordinates(
  coordinates: [number, number][],
  progressMeters: number,
): [number, number][] {
  return sliceLine(coordinates, 0, clampProgress(coordinates, progressMeters))
}

export function nearestProgressMeters(
  coordinates: [number, number][],
  location: LngLat,
): number {
  if (coordinates.length < 2) return 0
  const snapped = nearestPointOnLine(asLine(coordinates), point(toCoord(location)), {
    units: 'meters',
  })
  return snapped.properties.location ?? 0
}

export function flattenLegCoordinates(
  legs: { coordinates: [number, number][] }[],
): [number, number][] {
  const merged: [number, number][] = []
  for (const leg of legs) {
    for (const coordinate of leg.coordinates) {
      const prev = merged[merged.length - 1]
      if (!prev || prev[0] !== coordinate[0] || prev[1] !== coordinate[1]) {
        merged.push(coordinate)
      }
    }
  }
  return merged
}
