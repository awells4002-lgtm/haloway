import { useEffect, useRef } from 'react'
import {
  Map as MapLibreMap,
  Marker,
  LngLatBounds,
  setWorkerUrl,
} from 'maplibre-gl'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'
import 'maplibre-gl/dist/maplibre-gl.css'
import type { Appearance, LngLat, Place, WaypointStop } from '../types/navigation'
import { BASEMAPS } from './basemap'
import { updateRouteLayers, type RouteLayerState } from './layers'

setWorkerUrl(workerUrl)

type MapCanvasProps = {
  appearance: Appearance
  origin: Place | null
  destination: Place | null
  stops: WaypointStop[]
  corridorStops: Place[]
  userPosition: LngLat | null
  userHeading: number | null
  previewStop: Place | null
  layers: RouteLayerState
  openingCenter: LngLat
  openingZoom: number
  openingSource: 'gps' | 'approx' | 'continental'
  fitToken: string
  followUser: boolean
  recenterToken: string
  fitPadding?: { top: number; bottom: number; left: number; right: number }
  onUserPan: () => void
}

function pinElement(
  color: string,
  size: number,
  options?: { label?: string; className?: string; border?: string },
) {
  const el = document.createElement('div')
  el.className = `map-pin ${options?.className ?? ''}`.trim()
  el.style.width = `${size}px`
  el.style.height = `${size}px`
  el.style.background = color
  el.style.border = options?.border ?? '2px solid #fff'
  if (options?.label) el.textContent = options.label
  return el
}

function puckElement(heading: number | null) {
  const wrap = document.createElement('div')
  wrap.className = 'map-puck-wrap'
  wrap.dataset.testid = 'live-puck'
  const cone = document.createElement('div')
  cone.className = 'map-puck-cone'
  if (heading == null) cone.hidden = true
  else cone.style.transform = `rotate(${heading}deg)`
  const puck = document.createElement('div')
  puck.className = 'map-puck'
  wrap.append(cone, puck)
  return wrap
}

function updatePuckHeading(marker: Marker, heading: number | null) {
  const cone = marker.getElement().querySelector('.map-puck-cone') as HTMLElement | null
  if (!cone) return
  if (heading == null) {
    cone.hidden = true
    return
  }
  cone.hidden = false
  cone.style.transform = `rotate(${heading}deg)`
}

export function MapCanvas({
  appearance,
  origin,
  destination,
  stops,
  corridorStops,
  userPosition,
  userHeading,
  previewStop,
  layers,
  openingCenter,
  openingZoom,
  openingSource,
  fitToken,
  followUser,
  recenterToken,
  fitPadding,
  onUserPan,
}: MapCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const mapRef = useRef<MapLibreMap | null>(null)
  const markersRef = useRef<Marker[]>([])
  const puckRef = useRef<Marker | null>(null)
  const layersRef = useRef(layers)
  const appearanceRef = useRef(appearance)
  const followRef = useRef(followUser)
  const headingRef = useRef(userHeading)
  const onUserPanRef = useRef(onUserPan)
  const fallbackUsed = useRef(false)
  const openingCenterRef = useRef(openingCenter)
  const openingZoomRef = useRef(openingZoom)

  useEffect(() => {
    layersRef.current = layers
  }, [layers])

  useEffect(() => {
    followRef.current = followUser
  }, [followUser])

  useEffect(() => {
    headingRef.current = userHeading
  }, [userHeading])

  useEffect(() => {
    onUserPanRef.current = onUserPan
  }, [onUserPan])

  useEffect(() => {
    openingCenterRef.current = openingCenter
    openingZoomRef.current = openingZoom
  }, [openingCenter, openingZoom])

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return

    const map = new MapLibreMap({
      container: containerRef.current,
      style: BASEMAPS[appearance].primary,
      center: [openingCenterRef.current.lng, openingCenterRef.current.lat],
      zoom: openingZoomRef.current,
      attributionControl: false,
    })
    mapRef.current = map

    const applyLayers = () => {
      map.resize()
      updateRouteLayers(map, layersRef.current)
    }
    map.on('load', applyLayers)
    map.on('style.load', applyLayers)
    map.on('movestart', (event) => {
      if (event.originalEvent) onUserPanRef.current()
    })

    map.on('error', () => {
      if (fallbackUsed.current || map.isStyleLoaded()) return
      fallbackUsed.current = true
      map.setStyle(BASEMAPS[appearanceRef.current].fallback)
    })

    return () => {
      markersRef.current.forEach((marker) => marker.remove())
      puckRef.current?.remove()
      map.remove()
      mapRef.current = null
    }
    // Map is created once; appearance changes are handled below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (appearanceRef.current === appearance && map.isStyleLoaded()) {
      updateRouteLayers(map, layers)
      return
    }
    appearanceRef.current = appearance
    map.setStyle(BASEMAPS[appearance].primary)
  }, [appearance, layers])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (map.isStyleLoaded()) updateRouteLayers(map, layers)
  }, [layers])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    markersRef.current.forEach((marker) => marker.remove())
    markersRef.current = []

    const add = (
      place: Place,
      color: string,
      size: number,
      options?: { label?: string; className?: string; border?: string },
    ) => {
      const marker = new Marker({
        element: pinElement(color, size, options),
        anchor: 'center',
      })
        .setLngLat([place.coordinate.lng, place.coordinate.lat])
        .addTo(map)
      markersRef.current.push(marker)
    }

    if (origin) add(origin, '#7B208F', 16)
    corridorStops.forEach((place) => {
      if (previewStop && previewStop.id === place.id) return
      add(place, '#7B208F', 18)
    })
    stops
      .filter((stop) => !stop.completed)
      .forEach((stop, index) => {
        add(stop.place, '#F36A78', 22, {
          label: String(index + 1),
          className: 'stop',
        })
      })
    if (destination) add(destination, '#C9349B', 18)
    if (previewStop) {
      add(previewStop, '#FF9B55', 32, {
        label: '●',
        className: 'preview',
        border: '2.5px solid #fff',
      })
    }
  }, [origin, destination, stops, corridorStops, previewStop])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !userPosition) return
    if (!puckRef.current) {
      puckRef.current = new Marker({
        element: puckElement(headingRef.current),
        anchor: 'center',
        rotationAlignment: 'map',
      })
        .setLngLat([userPosition.lng, userPosition.lat])
        .addTo(map)
    } else {
      puckRef.current.setLngLat([userPosition.lng, userPosition.lat])
      updatePuckHeading(puckRef.current, headingRef.current)
    }
    if (followRef.current) {
      map.easeTo({
        center: [userPosition.lng, userPosition.lat],
        zoom: Math.max(map.getZoom(), 16),
        duration: 450,
      })
    }
  }, [userPosition, userHeading, followUser, recenterToken])

  useEffect(() => {
    const map = mapRef.current
    if (!map || followUser || destination) return
    map.easeTo({
      center: [openingCenter.lng, openingCenter.lat],
      zoom: openingZoom,
      duration: 450,
    })
  }, [destination, followUser, openingCenter.lat, openingCenter.lng, openingZoom])

  useEffect(() => {
    const map = mapRef.current
    if (!map || followUser) return
    const coords = [
      ...(origin ? [[origin.coordinate.lng, origin.coordinate.lat] as [number, number]] : []),
      ...stops
        .filter((stop) => !stop.completed)
        .map((stop) => [stop.place.coordinate.lng, stop.place.coordinate.lat] as [number, number]),
      ...(destination
        ? [[destination.coordinate.lng, destination.coordinate.lat] as [number, number]]
        : []),
      ...layers.remaining,
      ...layers.corridor,
      ...layers.alternatives.flat(),
      ...(previewStop
        ? [[previewStop.coordinate.lng, previewStop.coordinate.lat] as [number, number]]
        : []),
    ]
    if (coords.length < 2) return
    const bounds = coords.reduce(
      (acc, coordinate) => acc.extend(coordinate),
      new LngLatBounds(coords[0], coords[0]),
    )
    map.fitBounds(bounds, {
      padding: fitPadding ?? { top: 120, bottom: 220, left: 48, right: 48 },
      duration: 600,
      maxZoom: 15,
    })
  }, [fitToken])

  return (
    <div
      ref={containerRef}
      className="map-canvas"
      data-testid="map-canvas"
      data-opening-lat={openingCenter.lat.toFixed(4)}
      data-opening-lng={openingCenter.lng.toFixed(4)}
      data-opening-zoom={String(openingZoom)}
      data-opening-source={openingSource}
    />
  )
}
