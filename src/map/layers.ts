import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl'
import type { Feature, FeatureCollection, LineString, Polygon, MultiPolygon } from 'geojson'
import { corridorHalo } from '../geo/corridor'

const EMPTY: FeatureCollection = { type: 'FeatureCollection', features: [] }

function lineFeature(coordinates: [number, number][]): Feature<LineString> {
  const safe =
    coordinates.length >= 2 ? coordinates : [coordinates[0] ?? [0, 0], coordinates[0] ?? [0, 0]]
  return {
    type: 'Feature',
    properties: {},
    geometry: { type: 'LineString', coordinates: safe },
  }
}

function collection(features: Feature[]): FeatureCollection {
  return { type: 'FeatureCollection', features }
}

export function ensureRouteLayers(map: MapLibreMap) {
  if (!map.getSource('corridor')) {
    map.addSource('corridor', { type: 'geojson', data: EMPTY })
    map.addSource('alternatives', { type: 'geojson', data: EMPTY })
    map.addSource('passed', { type: 'geojson', data: EMPTY })
    map.addSource('remaining', { type: 'geojson', data: EMPTY })
    map.addSource('detour', { type: 'geojson', data: EMPTY })
  }

  if (!map.getLayer('corridor-fill')) {
    map.addLayer({
      id: 'corridor-fill',
      type: 'fill',
      source: 'corridor',
      paint: { 'fill-color': 'rgba(201,52,155,0.11)' },
    })
    map.addLayer({
      id: 'corridor-line',
      type: 'line',
      source: 'corridor',
      paint: {
        'line-color': '#7B208F',
        'line-opacity': 0.45,
        'line-width': 1.5,
        'line-dasharray': [4, 4],
      },
    })
    map.addLayer({
      id: 'alternatives-line',
      type: 'line',
      source: 'alternatives',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#C9349B', 'line-width': 5, 'line-opacity': 0.38 },
    })
    map.addLayer({
      id: 'passed-line',
      type: 'line',
      source: 'passed',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#7B208F', 'line-width': 6, 'line-opacity': 0.28 },
    })
    map.addLayer({
      id: 'remaining-casing',
      type: 'line',
      source: 'remaining',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#3B146B', 'line-width': 9 },
    })
    map.addLayer({
      id: 'remaining-line',
      type: 'line',
      source: 'remaining',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#7B208F', 'line-width': 6 },
    })
    map.addLayer({
      id: 'detour-casing',
      type: 'line',
      source: 'detour',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#3B146B',
        'line-width': 6.5,
        'line-dasharray': [6, 4],
      },
    })
    map.addLayer({
      id: 'detour-line',
      type: 'line',
      source: 'detour',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#F87572',
        'line-width': 4.5,
        'line-dasharray': [6, 4],
      },
    })
  }
}

function setSource(map: MapLibreMap, id: string, data: FeatureCollection | Feature) {
  const source = map.getSource(id) as GeoJSONSource | undefined
  source?.setData(data)
}

export type RouteLayerState = {
  remaining: [number, number][]
  passed: [number, number][]
  alternatives: [number, number][][]
  corridor: [number, number][]
  showCorridor: boolean
  detour: [number, number][]
}

export function updateRouteLayers(map: MapLibreMap, state: RouteLayerState) {
  ensureRouteLayers(map)

  const halo = state.showCorridor ? corridorHalo(state.corridor) : null
  setSource(
    map,
    'corridor',
    halo ? collection([halo as Feature<Polygon | MultiPolygon>]) : EMPTY,
  )
  setSource(
    map,
    'alternatives',
    collection(state.alternatives.map((coordinates) => lineFeature(coordinates))),
  )
  setSource(
    map,
    'passed',
    state.passed.length >= 2 ? collection([lineFeature(state.passed)]) : EMPTY,
  )
  setSource(
    map,
    'remaining',
    state.remaining.length >= 2 ? collection([lineFeature(state.remaining)]) : EMPTY,
  )
  setSource(
    map,
    'detour',
    state.detour.length >= 2 ? collection([lineFeature(state.detour)]) : EMPTY,
  )
}
