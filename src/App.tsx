import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { MapCanvas } from './map/MapCanvas'
import { createDefaultProviders } from './providers'
import { FALLBACK_ORIGIN, ROUTE_PRESETS } from './state/presets'
import { useAppearance } from './hooks/useAppearance'
import { useIsDesktop } from './hooks/useIsDesktop'
import {
  locationStatusMessage,
  navigationLocationMessage,
  useLiveLocation,
} from './hooks/useLiveLocation'
import { BottomSheet } from './ui/BottomSheet'
import { CategoryIcon } from './ui/CategoryIcon'
import {
  formatAddedMinutes,
  formatArrival,
  formatDistance,
  formatDuration,
  formatOffRoute,
} from './ui/format'
import {
  corridorEmptyMessage,
  filterPlacesForStopSearch,
  remainingRouteCoordinates,
  SHORT_ROUTE_EMPTY_MESSAGE,
  stopSearchSegment,
  stopSearchWindow,
  type StopSearchMode,
} from './geo/corridor'
import {
  applyStopInsertion,
  chooseLeastDetourInsertion,
  rankCorridorMatches,
  remainingWaypoints,
} from './geo/detour'
import {
  createPlannedLocation,
  filledPlannedStops,
  movePlannedLocation,
  plannedFromStops,
  plannedRouteKey,
  plannedRouteSummary,
  removePlannedLocation,
  type PlannedLocation,
} from './geo/planned'
import { maneuverSymbol, nextManeuver } from './geo/maneuvers'
import { lineLengthMeters, passedCoordinates } from './geo/polyline'
import {
  createOffRouteTracker,
  observeOffRoute,
  projectOntoRoute,
} from './geo/tracking'
import type {
  AppMode,
  LngLat,
  Place,
  PoiCategory,
  RankedStop,
  RoutePlan,
  SheetDetent,
  WaypointStop,
} from './types/navigation'
import { POI_CATEGORIES } from './types/navigation'

const providers = createDefaultProviders()

function placeFromLocation(coordinate: LngLat, name = 'Current Location'): Place {
  return {
    id: `loc-${coordinate.lat.toFixed(5)}-${coordinate.lng.toFixed(5)}`,
    name,
    coordinate,
  }
}

export default function App() {
  const { appearance, toggleAppearance } = useAppearance()
  const desktop = useIsDesktop()
  const live = useLiveLocation()
  const [mode, setMode] = useState<AppMode>('search')
  const [detent, setDetent] = useState<SheetDetent>('half')
  const [origin, setOrigin] = useState<Place | null>(null)
  const [destination, setDestination] = useState<Place | null>(null)
  const [originQuery, setOriginQuery] = useState('')
  const [destinationQuery, setDestinationQuery] = useState('')
  const [activeField, setActiveField] = useState<string>('destination')
  const [planned, setPlanned] = useState<PlannedLocation[]>([])
  const [dragIndex, setDragIndex] = useState<number | null>(null)
  const [navStarted, setNavStarted] = useState(false)
  const [suggestions, setSuggestions] = useState<Place[]>([])
  const [routes, setRoutes] = useState<RoutePlan[]>([])
  const [selectedRoute, setSelectedRoute] = useState(0)
  const [routing, setRouting] = useState(false)
  const [routeError, setRouteError] = useState<string | null>(null)
  const [stops, setStops] = useState<WaypointStop[]>([])
  const [progressMeters, setProgressMeters] = useState(0)
  const [followUser, setFollowUser] = useState(false)
  const [recenterToken, setRecenterToken] = useState('idle')
  const [poiQuery, setPoiQuery] = useState('')
  const [poiCategory, setPoiCategory] = useState<PoiCategory | null>(null)
  const [rankedStops, setRankedStops] = useState<RankedStop[]>([])
  const [poiLoading, setPoiLoading] = useState(false)
  const [poiSettled, setPoiSettled] = useState(false)
  const [poiError, setPoiError] = useState<string | null>(null)
  const [preview, setPreview] = useState<RankedStop | null>(null)
  const [previewDetour, setPreviewDetour] = useState<[number, number][]>([])
  const [previewAdded, setPreviewAdded] = useState(0)
  const [toast, setToast] = useState<string | null>(null)
  const [fitToken, setFitToken] = useState('boot')
  const [stopSearchMode, setStopSearchMode] = useState<StopSearchMode>('ahead')
  const searchAbort = useRef<AbortController | null>(null)
  const poiAbort = useRef<AbortController | null>(null)
  const originLocked = useRef(false)
  const offRouteTracker = useRef(createOffRouteTracker())
  const rerouting = useRef(false)
  const followPaused = useRef(false)
  const lastOriginFix = useRef<LngLat | null>(null)
  const reversedOrigin = useRef(false)

  const inStopFlow = mode === 'addStop' || mode === 'stopPreview'
  const navigating = navStarted && (mode === 'active' || inStopFlow)
  const setupVisible = mode === 'search' || mode === 'preview'
  const activeRoute = routes[selectedRoute] ?? null
  const plannedStops = useMemo(() => filledPlannedStops(planned), [planned])
  const routeKey = plannedRouteKey(origin, planned, destination)
  const mapStops = navigating ? stops : plannedStops
  const remaining = useMemo(
    () =>
      activeRoute
        ? remainingRouteCoordinates(activeRoute.coordinates, progressMeters)
        : [],
    [activeRoute, progressMeters],
  )
  const passed = useMemo(
    () => (activeRoute ? passedCoordinates(activeRoute.coordinates, progressMeters) : []),
    [activeRoute, progressMeters],
  )
  const userPosition = live.fix?.coordinate ?? origin?.coordinate ?? null
  const userHeading = live.fix?.heading ?? null

  const remainingDistance = activeRoute
    ? Math.max(0, lineLengthMeters(activeRoute.coordinates) - progressMeters)
    : 0
  const stopWindow = useMemo(() => stopSearchWindow(remaining), [remaining])
  const stopSegment = useMemo(
    () => stopSearchSegment(remaining, stopSearchMode),
    [remaining, stopSearchMode],
  )
  const stopWindowCopy = stopSegment.label
  const shortAheadRoute =
    (navigating || inStopFlow) && stopSearchMode === 'ahead' && !stopWindow.searchable
  const remainingSeconds = activeRoute
    ? activeRoute.durationSeconds * (remainingDistance / Math.max(activeRoute.distanceMeters, 1))
    : 0
  const maneuvers = activeRoute?.legs.flatMap((leg) => leg.maneuvers) ?? []
  const upcoming = activeRoute
    ? nextManeuver(maneuvers, activeRoute.coordinates, progressMeters)
    : null
  const nextStop = stops.find((stop) => !stop.completed) ?? null
  const queryLabel = poiCategory
    ? POI_CATEGORIES.find((item) => item.id === poiCategory)?.label ?? ''
    : poiQuery
  const locationNote = locationStatusMessage(live.status)
  const showLocationRetry = live.status === 'denied' || live.status === 'unavailable'

  const showToast = useCallback((message: string) => {
    setToast(message)
    window.setTimeout(() => setToast(null), 2500)
  }, [])

  const durationFor = useCallback(async (waypoints: LngLat[]) => {
    const result = await providers.routing.route({ waypoints, alternatives: false })
    return result.routes[0]?.durationSeconds ?? 0
  }, [])

  const calculateRoutes = useCallback(
    async (from: Place, to: Place, via: WaypointStop[] = [], alternatives = true) => {
      setRouting(true)
      setRouteError(null)
      try {
        const waypoints = remainingWaypoints(
          from.coordinate,
          via,
          to.coordinate,
        )
        const result = await providers.routing.route({
          waypoints,
          alternatives: alternatives && via.every((stop) => stop.completed),
        })
        setRoutes(result.routes)
        setSelectedRoute(0)
        setFitToken(`route-${Date.now()}`)
        return result.routes[0] ?? null
      } catch (error) {
        setRouteError(error instanceof Error ? error.message : 'Unable to calculate a route')
        return null
      } finally {
        setRouting(false)
      }
    },
    [],
  )

  const recenter = useCallback(() => {
    if (!userPosition) return
    followPaused.current = false
    setFollowUser(true)
    setRecenterToken(`recenter-${Date.now()}`)
  }, [userPosition])

  useEffect(() => {
    if (!live.fix || originLocked.current || navigating || inStopFlow) return
    const previous = lastOriginFix.current
    if (previous) {
      const meters = Math.hypot(
        (live.fix.coordinate.lat - previous.lat) * 111_320,
        (live.fix.coordinate.lng - previous.lng) *
          111_320 *
          Math.cos((previous.lat * Math.PI) / 180),
      )
      if (meters < 25) return
    }
    lastOriginFix.current = live.fix.coordinate
    const place = placeFromLocation(live.fix.coordinate)
    setOrigin(place)
    setOriginQuery(place.name)
    if (reversedOrigin.current) return
    reversedOrigin.current = true
    void providers.geocoding.reverse?.(live.fix.coordinate).then((resolved) => {
      if (!resolved || originLocked.current) return
      setOrigin({ ...resolved, name: 'Current Location', coordinate: live.fix!.coordinate })
    })
  }, [inStopFlow, live.fix, navigating])

  useEffect(() => {
    if (live.status === 'pending' || live.fix || originLocked.current) return
    setOrigin((current) => current ?? FALLBACK_ORIGIN)
    setOriginQuery((current) => current || FALLBACK_ORIGIN.name)
  }, [live.fix, live.status])

  useEffect(() => {
    const plannedRow = planned.find((row) => row.id === activeField)
    const query =
      activeField === 'origin'
        ? originQuery
        : activeField === 'destination'
          ? destinationQuery
          : (plannedRow?.query ?? '')
    const selected =
      activeField === 'origin' ? origin : activeField === 'destination' ? destination : plannedRow?.place
    if (!setupVisible || query.trim().length < 2 || selected?.name === query) {
      setSuggestions([])
      return
    }
    const handle = window.setTimeout(() => {
      searchAbort.current?.abort()
      const controller = new AbortController()
      searchAbort.current = controller
      void providers.geocoding
        .autocomplete(query, {
          proximity: origin?.coordinate,
          signal: controller.signal,
        })
        .then(setSuggestions)
        .catch(() => setSuggestions([]))
    }, 250)
    return () => window.clearTimeout(handle)
  }, [
    activeField,
    destination,
    destinationQuery,
    origin,
    origin?.coordinate,
    originQuery,
    planned,
    setupVisible,
  ])

  useEffect(() => {
    if (navStarted) return
    if (!origin || !destination) {
      setRoutes([])
      setMode((current) => (current === 'preview' ? 'search' : current))
      return
    }
    const via = filledPlannedStops(planned)
    void calculateRoutes(origin, destination, via, via.length === 0).then((route) => {
      if (route) {
        setMode((current) => (current === 'search' || current === 'preview' ? 'preview' : current))
        if (!desktop) {
          const editingEmpty = planned.some((row) => !row.place)
          setDetent(editingEmpty ? 'full' : 'half')
        } else {
          setDetent((current) => (current === 'peek' ? 'half' : current))
        }
      }
    })
    // Recalculate when filled planned places change; empty rows keep the same routeKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calculateRoutes, desktop, destination, navStarted, origin, routeKey])

  useEffect(() => {
    if (navigating && live.fix && !followPaused.current) {
      setFollowUser(true)
    }
  }, [live.fix, navigating])

  useEffect(() => {
    if (!navigating || !activeRoute || !live.fix) {
      if (!navigating) setProgressMeters(0)
      return
    }

    const projection = projectOntoRoute(activeRoute.coordinates, live.fix.coordinate)
    setProgressMeters(projection.progressMeters)

    const observed = observeOffRoute(
      offRouteTracker.current,
      projection.offRouteMeters,
      Date.now(),
      live.fix.accuracy,
    )
    offRouteTracker.current = observed.tracker
    if (!observed.shouldReroute || !destination || rerouting.current) return

    rerouting.current = true
    const from = placeFromLocation(live.fix.coordinate)
    void calculateRoutes(from, destination, stops, false)
      .then((route) => {
        if (route) {
          setProgressMeters(0)
          showToast('Route updated · rerouted')
        }
      })
      .finally(() => {
        rerouting.current = false
      })
  }, [activeRoute, calculateRoutes, destination, live.fix, navigating, showToast, stops])

  const searchStops = useCallback(async () => {
    if (!activeRoute || !stopSegment.searchable) {
      setRankedStops([])
      setPoiLoading(false)
      setPoiSettled(true)
      return
    }
    poiAbort.current?.abort()
    const controller = new AbortController()
    poiAbort.current = controller
    setPoiLoading(true)
    setPoiSettled(false)
    setPoiError(null)
    try {
      const places = await providers.poi.search({
        remainingCoordinates: stopSegment.coordinates,
        category: poiCategory ?? undefined,
        query: poiCategory ? undefined : poiQuery,
        signal: controller.signal,
      })
      const corridor = filterPlacesForStopSearch(places, remaining, stopSearchMode)
      if (corridor.length === 0) {
        setRankedStops([])
        return
      }
      setRankedStops(
        corridor.map((match) => ({
          ...match,
          addedSeconds: Math.max(60, match.offRouteMiles * 180),
          insertIndex: 1,
        })),
      )
      const via = navigating ? stops : plannedStops
      const current = navigating
        ? (userPosition ?? origin?.coordinate ?? FALLBACK_ORIGIN.coordinate)
        : (origin?.coordinate ?? userPosition ?? FALLBACK_ORIGIN.coordinate)
      const waypoints = remainingWaypoints(
        current,
        via,
        destination?.coordinate ?? FALLBACK_ORIGIN.coordinate,
      )
      const ranked = await rankCorridorMatches(corridor, waypoints, durationFor)
      if (!controller.signal.aborted) setRankedStops(ranked)
    } catch {
      if (controller.signal.aborted) return
      setPoiError(null)
      setRankedStops([])
    } finally {
      if (!controller.signal.aborted) {
        setPoiLoading(false)
        setPoiSettled(true)
      }
    }
  }, [
    activeRoute,
    destination?.coordinate,
    durationFor,
    navigating,
    origin?.coordinate,
    plannedStops,
    poiCategory,
    poiQuery,
    remaining,
    stopSearchMode,
    stopSegment.coordinates,
    stopSegment.searchable,
    stops,
    userPosition,
  ])

  useEffect(() => {
    if (mode === 'addStop' && shortAheadRoute && !desktop) {
      setDetent('full')
    }
  }, [desktop, mode, shortAheadRoute])

  useEffect(() => {
    if (mode !== 'addStop') {
      setPoiLoading(false)
      setPoiSettled(false)
      return
    }
    if (shortAheadRoute) {
      setRankedStops([])
      setPoiLoading(false)
      setPoiSettled(true)
      return
    }
    if (!poiCategory && poiQuery.trim().length < 2) {
      setRankedStops([])
      setPoiLoading(false)
      setPoiSettled(false)
      return
    }
    setPoiSettled(false)
    setPoiLoading(true)
    const handle = window.setTimeout(() => {
      void searchStops()
    }, 350)
    return () => window.clearTimeout(handle)
  }, [mode, poiCategory, poiQuery, remaining, searchStops, shortAheadRoute, stopSearchMode])

  const startNavigation = () => {
    if (!activeRoute || !origin) return
    setStops(filledPlannedStops(planned))
    setNavStarted(true)
    setMode('active')
    setDetent('peek')
    followPaused.current = false
    setFollowUser(Boolean(live.fix))
    setFitToken(`go-${Date.now()}`)
    if (live.fix) setRecenterToken(`go-${Date.now()}`)
  }

  const endNavigation = () => {
    setPlanned(plannedFromStops(stops))
    setNavStarted(false)
    setMode(origin && destination ? 'preview' : 'search')
    setDetent('half')
    setProgressMeters(0)
    followPaused.current = false
    setFollowUser(false)
    setStops([])
    setPreview(null)
    setPreviewDetour([])
    setRankedStops([])
    offRouteTracker.current = createOffRouteTracker()
  }

  const resumeFollow = () => {
    followPaused.current = false
    setFollowUser(Boolean(live.fix))
    if (live.fix) setRecenterToken(`follow-${Date.now()}`)
  }

  const closeAddStop = () => {
    setPreview(null)
    setPreviewDetour([])
    setRankedStops([])
    if (navStarted) {
      setMode('active')
      resumeFollow()
      return
    }
    setMode(origin && destination ? 'preview' : 'search')
    setDetent('half')
  }

  const openAddStop = () => {
    setMode('addStop')
    setDetent('half')
    setPreview(null)
    setPreviewDetour([])
    setStopSearchMode('ahead')
    followPaused.current = true
    setFollowUser(false)
    setFitToken(`addstop-${Date.now()}`)
  }

  const insertionStops = navigating ? stops : plannedStops
  const insertionOrigin = navigating
    ? userPosition
    : (origin?.coordinate ?? userPosition)

  const previewStop = async (stop: RankedStop) => {
    if (!destination || !insertionOrigin) return
    setPreview(stop)
    setMode('stopPreview')
    setDetent('peek')
    try {
      const waypoints = remainingWaypoints(insertionOrigin, insertionStops, destination.coordinate)
      const choice = await chooseLeastDetourInsertion(
        waypoints,
        stop.place.coordinate,
        durationFor,
      )
      setPreviewAdded(Math.max(0, choice.addedSeconds))
      const detour = await providers.routing.route({
        waypoints: [insertionOrigin, stop.place.coordinate],
        alternatives: false,
      })
      setPreviewDetour(detour.routes[0]?.coordinates ?? [])
      setFitToken(`preview-${stop.place.id}`)
    } catch {
      setPreviewDetour([
        [insertionOrigin.lng, insertionOrigin.lat],
        [stop.place.coordinate.lng, stop.place.coordinate.lat],
      ])
      setPreviewAdded(stop.addedSeconds)
    }
  }

  const addStop = async (stop: RankedStop) => {
    if (!destination || !insertionOrigin) return
    const waypoints = remainingWaypoints(insertionOrigin, insertionStops, destination.coordinate)
    const choice = await chooseLeastDetourInsertion(
      waypoints,
      stop.place.coordinate,
      durationFor,
    )
    const nextStops = applyStopInsertion(insertionStops, stop.place, choice.insertIndex)
    setPreview(null)
    setPreviewDetour([])
    if (navStarted) {
      setStops(nextStops)
      const from = placeFromLocation(insertionOrigin, origin?.name ?? 'Current Location')
      await calculateRoutes(from, destination, nextStops, false)
      setProgressMeters(0)
      setMode('active')
      setDetent('peek')
      resumeFollow()
    } else {
      setPlanned(plannedFromStops(nextStops))
      setMode('preview')
      setDetent('half')
    }
    showToast(`Route updated · ${formatAddedMinutes(choice.addedSeconds)}`)
  }

  const recalculateFromCurrent = async (nextStops: WaypointStop[]) => {
    if (!destination || !userPosition) return
    const from = placeFromLocation(userPosition, origin?.name ?? 'Current Location')
    await calculateRoutes(from, destination, nextStops, false)
    setProgressMeters(0)
  }

  const applyPreset = (id: string) => {
    const preset = ROUTE_PRESETS.find((item) => item.id === id)
    if (!preset) return
    originLocked.current = true
    setOrigin(preset.origin)
    setDestination(preset.destination)
    setOriginQuery(preset.origin.name)
    setDestinationQuery(preset.destination.name)
    setPlanned([])
    setNavStarted(false)
    setStops([])
    setMode('search')
    setSuggestions([])
  }

  const pickSuggestion = (place: Place) => {
    if (activeField === 'origin') {
      originLocked.current = true
      setOrigin(place)
      setOriginQuery(place.name)
    } else if (activeField === 'destination') {
      setDestination(place)
      setDestinationQuery(place.name)
    } else {
      setPlanned((rows) =>
        rows.map((row) => (row.id === activeField ? { ...row, place, query: place.name } : row)),
      )
    }
    setSuggestions([])
    if (!desktop) setDetent('half')
  }

  const addPlannedLocation = () => {
    const next = createPlannedLocation()
    setPlanned((rows) => [...rows, next])
    setActiveField(next.id)
    if (!desktop) setDetent('full')
  }

  const setupList = (
    <div className="search-stack" data-testid="route-setup">
      <label className="field">
        <span className="dot" style={{ background: '#7B208F' }} />
        <input
          data-testid="origin-input"
          value={originQuery}
          placeholder="Current location"
          onFocus={() => setActiveField('origin')}
          onChange={(event) => {
            originLocked.current = true
            setOriginQuery(event.target.value)
            setOrigin(null)
            setActiveField('origin')
          }}
        />
      </label>
      {planned.map((row, index) => (
        <div
          key={row.id}
          className={`planned-row ${dragIndex === index ? 'dragging' : ''}`}
          data-testid={`planned-row-${index}`}
          draggable={desktop}
          onDragStart={() => setDragIndex(index)}
          onDragOver={(event) => event.preventDefault()}
          onDrop={() => {
            if (dragIndex == null || dragIndex === index) return
            setPlanned((rows) => {
              const next = rows.slice()
              const [moved] = next.splice(dragIndex, 1)
              next.splice(index, 0, moved)
              return next
            })
            setDragIndex(null)
          }}
          onDragEnd={() => setDragIndex(null)}
        >
          <span className="planned-index" aria-hidden>
            {index + 1}
          </span>
          <label className="field planned-field">
            <input
              data-testid={`planned-input-${index}`}
              value={row.query}
              placeholder={`Location ${index + 1}`}
              onFocus={() => setActiveField(row.id)}
              onChange={(event) => {
                const query = event.target.value
                setActiveField(row.id)
                setPlanned((rows) =>
                  rows.map((item) => (item.id === row.id ? { ...item, query } : item)),
                )
              }}
            />
          </label>
          <div className="planned-actions">
            <button
              type="button"
              className="icon-btn planned-btn"
              data-testid={`planned-up-${index}`}
              aria-label={`Move location ${index + 1} up`}
              disabled={index === 0}
              onClick={() => setPlanned((rows) => movePlannedLocation(rows, index, -1))}
            >
              ↑
            </button>
            <button
              type="button"
              className="icon-btn planned-btn"
              data-testid={`planned-down-${index}`}
              aria-label={`Move location ${index + 1} down`}
              disabled={index === planned.length - 1}
              onClick={() => setPlanned((rows) => movePlannedLocation(rows, index, 1))}
            >
              ↓
            </button>
            <button
              type="button"
              className="icon-btn planned-btn"
              data-testid={`planned-remove-${index}`}
              aria-label={`Remove location ${index + 1}`}
              onClick={() => setPlanned((rows) => removePlannedLocation(rows, index))}
            >
              ×
            </button>
          </div>
        </div>
      ))}
      <label className="field">
        <span className="dot" style={{ background: '#C9349B' }} />
        <input
          data-testid="destination-input"
          value={destinationQuery}
          placeholder="Search destination"
          onFocus={() => setActiveField('destination')}
          onChange={(event) => {
            setDestinationQuery(event.target.value)
            setDestination(null)
            setActiveField('destination')
          }}
        />
      </label>
      <button
        type="button"
        className="ghost-btn add-location-btn"
        data-testid="add-location"
        onClick={addPlannedLocation}
      >
        + Add location
      </button>
    </div>
  )

  const suggestionList = suggestions.length > 0 && (
    <div className="suggestions">
      {suggestions.map((place) => (
        <button
          key={place.id}
          className="suggestion"
          data-testid="suggestion"
          onClick={() => pickSuggestion(place)}
        >
          {place.name}
          {place.address && <small>{place.address}</small>}
        </button>
      ))}
    </div>
  )

  const panel = (
    <>
      {mode === 'search' && (
        <div>
          <div className="brand-lockup">
            <img className="brand-mark" src="/favicon.svg" alt="" width="36" height="36" />
            <div>
              <h1 className="panel-title">Haloway</h1>
              <p className="tagline">Fastest routes. Stops within 1 mile.</p>
            </div>
          </div>
          {setupList}
          <p className="locate-fallback" data-testid="location-status">
            {locationNote}
          </p>
          {showLocationRetry && (
            <button className="ghost-btn retry-btn" data-testid="location-retry" onClick={live.retry}>
              Retry location
            </button>
          )}
          {suggestionList}
          <div className="preset-row">
            {ROUTE_PRESETS.map((preset) => (
              <button
                key={preset.id}
                className="chip"
                data-testid={`preset-${preset.id}`}
                onClick={() => applyPreset(preset.id)}
              >
                {preset.label}
              </button>
            ))}
          </div>
          {routing && <p className="muted">Calculating routes…</p>}
          {routeError && <p className="muted">{routeError}</p>}
        </div>
      )}

      {mode === 'preview' && (
        <div>
          <h1 className="panel-title">Route Setup</h1>
          {setupList}
          {suggestionList}
          <p className="muted" data-testid="route-summary">
            {plannedRouteSummary(origin?.name, planned, destination?.name)}
          </p>
          {routing && <p className="muted">Calculating routes…</p>}
          {routeError && <p className="muted">{routeError}</p>}
          {routes.map((route, index) => (
            <button
              key={route.id}
              className={`route-card ${index === selectedRoute ? 'selected' : ''}`}
              data-testid={`route-${index}`}
              onClick={() => {
                setSelectedRoute(index)
                setFitToken(`alt-${index}`)
              }}
            >
              <strong className="tabular">{formatDuration(route.durationSeconds)}</strong>
              <div className="muted tabular">
                {formatDistance(route.distanceMeters)} · {index === 0 ? 'Fastest' : `Alternative ${index}`}
              </div>
            </button>
          ))}
          <button
            className="add-btn preview-add-stop"
            data-testid="preview-add-stop"
            onClick={openAddStop}
            disabled={!activeRoute}
          >
            Add Stop
          </button>
          <button className="go-btn" data-testid="go-button" onClick={startNavigation}>
            Go
          </button>
          <button
            className="ghost-btn"
            style={{ marginTop: 8, width: '100%' }}
            onClick={() => {
              setMode('search')
              setDestination(null)
              setRoutes([])
            }}
          >
            Edit search
          </button>
        </div>
      )}

      {(mode === 'active' || mode === 'stopPreview') && activeRoute && (
        <div>
          <div className="eta-row">
            <div>
              <div className="eta-main tabular">
                {formatDuration(remainingSeconds + (mode === 'stopPreview' ? previewAdded : 0))}
              </div>
              <div className="muted tabular">
                {formatDistance(remainingDistance)} · arrive {formatArrival(remainingSeconds)}
                {nextStop ? ` · next ${nextStop.place.name}` : ''}
              </div>
            </div>
            {mode === 'active' ? (
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="add-btn" data-testid="add-stop-button" onClick={openAddStop}>
                  Add Stop
                </button>
                <button className="ghost-btn end-btn" data-testid="end-route" onClick={endNavigation}>
                  End
                </button>
              </div>
            ) : (
              <button
                className="add-btn"
                data-testid="confirm-add-stop"
                onClick={() => preview && void addStop(preview)}
              >
                Add
              </button>
            )}
          </div>
          {mode === 'stopPreview' && preview && (
            <p className="muted tabular" data-testid="preview-eta">
              {preview.place.name} · {formatAddedMinutes(previewAdded || preview.addedSeconds)} ·{' '}
              {formatOffRoute(preview.offRouteMiles)}
            </p>
          )}
          {(detent !== 'peek' || desktop) && (
            <div style={{ marginTop: 16 }}>
              <div className="stop-manage">
                <strong>Stops</strong>
              </div>
              {stops.length === 0 && <p className="muted">No stops yet</p>}
              {stops.map((stop, index) => (
                <div key={stop.id} className="stop-manage">
                  <span style={{ flex: 1 }}>
                    {stop.completed ? '✓ ' : ''}
                    {stop.place.name}
                  </span>
                  <button
                    className="ghost-btn"
                    disabled={index === 0}
                    onClick={() => {
                      const next = stops.slice()
                      ;[next[index - 1], next[index]] = [next[index], next[index - 1]]
                      setStops(next)
                      void recalculateFromCurrent(next)
                    }}
                  >
                    Up
                  </button>
                  <button
                    className="ghost-btn"
                    disabled={index === stops.length - 1}
                    onClick={() => {
                      const next = stops.slice()
                      ;[next[index + 1], next[index]] = [next[index], next[index + 1]]
                      setStops(next)
                      void recalculateFromCurrent(next)
                    }}
                  >
                    Down
                  </button>
                  <button
                    className="ghost-btn"
                    onClick={() => {
                      const next = stops.filter((item) => item.id !== stop.id)
                      setStops(next)
                      void recalculateFromCurrent(next)
                    }}
                  >
                    Remove
                  </button>
                  {!stop.completed && (
                    <>
                      <button
                        className="ghost-btn"
                        onClick={() => {
                          const next = stops.map((item) =>
                            item.id === stop.id ? { ...item, completed: true } : item,
                          )
                          setStops(next)
                          void recalculateFromCurrent(next)
                        }}
                      >
                        Done
                      </button>
                      <button
                        className="ghost-btn"
                        onClick={() => {
                          const next = stops.map((item) =>
                            item.id === stop.id ? { ...item, completed: true } : item,
                          )
                          setStops(next)
                          void recalculateFromCurrent(next)
                        }}
                      >
                        Skip
                      </button>
                    </>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {mode === 'addStop' && (
        <div>
          <div className="eta-row">
            <h1 className="panel-title" style={{ margin: 0 }}>
              Add Stop
            </h1>
            <button className="ghost-btn" data-testid="close-add-stop" onClick={closeAddStop}>
              Close
            </button>
          </div>
          <div className="segmented" data-testid="stop-search-toggle" role="tablist" aria-label="Stop search range">
            <button
              type="button"
              role="tab"
              aria-selected={stopSearchMode === 'ahead'}
              className={`segment ${stopSearchMode === 'ahead' ? 'active' : ''}`}
              data-testid="stop-search-ahead"
              onClick={() => setStopSearchMode('ahead')}
            >
              Next 0.5–5 mi
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={stopSearchMode === 'full'}
              className={`segment ${stopSearchMode === 'full' ? 'active' : ''}`}
              data-testid="stop-search-full"
              onClick={() => setStopSearchMode('full')}
            >
              Full route
            </button>
          </div>
          <div className="chip-row">
            {POI_CATEGORIES.map((category) => (
              <button
                key={category.id}
                className={`chip ${poiCategory === category.id ? 'active' : ''}`}
                data-testid={`category-${category.id}`}
                onClick={() => {
                  setPoiCategory(category.id)
                  setPoiQuery('')
                }}
              >
                {category.label}
              </button>
            ))}
          </div>
          <p className="corridor-window" data-testid="corridor-window">
            {stopWindowCopy}
          </p>
          {shortAheadRoute && (
            <div className="empty-state short-route-empty" data-testid="empty-state">
              <p>{SHORT_ROUTE_EMPTY_MESSAGE}</p>
              <p className="muted">Switch to Full route to search stops along the rest of your remaining route.</p>
              <button
                className="go-btn"
                data-testid="switch-full-route"
                onClick={() => setStopSearchMode('full')}
              >
                Search full route
              </button>
            </div>
          )}
          <label className="field" style={{ marginTop: 12 }}>
            <input
              data-testid="poi-search-input"
              value={poiQuery}
              placeholder="Search along route"
              onChange={(event) => {
                setPoiQuery(event.target.value)
                setPoiCategory(null)
              }}
            />
          </label>
          {poiLoading && (
            <p className="muted" data-testid="poi-searching">
              Searching {stopWindowCopy}…
            </p>
          )}
          {poiError && <p className="muted">Places lookup is slow. Try again in a moment.</p>}
          {!shortAheadRoute && !poiLoading && poiSettled && !poiError && (poiCategory || poiQuery.trim().length >= 2) && rankedStops.length === 0 && (
            <div className="empty-state" data-testid="empty-state">
              <p>{corridorEmptyMessage(queryLabel)}</p>
              <div className="chip-row" style={{ justifyContent: 'center' }}>
                {POI_CATEGORIES.map((category) => (
                  <button
                    key={category.id}
                    className="chip"
                    onClick={() => {
                      setPoiCategory(category.id)
                      setPoiQuery('')
                    }}
                  >
                    {category.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          {rankedStops.map((stop) => (
            <div key={stop.place.id} className="stop-row" data-testid="stop-result">
              <button
                className="stop-row"
                style={{ border: 0, padding: 0, flex: 1 }}
                onClick={() => void previewStop(stop)}
              >
                <CategoryIcon category={stop.place.category ?? poiCategory ?? undefined} />
                <span className="stop-copy">
                  <strong>{stop.place.name}</strong>
                  <span className="muted tabular">
                    <span
                      className={`badge ${
                        Math.max(1, Math.round(stop.addedSeconds / 60)) <= 3
                          ? 'badge-short'
                          : 'badge-long'
                      }`}
                    >
                      {formatAddedMinutes(stop.addedSeconds)}
                    </span>
                    {formatOffRoute(stop.offRouteMiles)}
                  </span>
                </span>
              </button>
              <button
                className="add-pill"
                data-testid="stop-add"
                onClick={() => void addStop(stop)}
              >
                Add
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  )

  const layers = {
    remaining: navigating ? remaining : (activeRoute?.coordinates ?? []),
    passed: navigating ? passed : [],
    alternatives:
      mode === 'preview'
        ? routes.filter((_, index) => index !== selectedRoute).map((route) => route.coordinates)
        : [],
    corridor: stopSegment.coordinates,
    showCorridor: (mode === 'addStop' || mode === 'stopPreview') && stopSegment.searchable,
    detour: previewDetour,
  }

  return (
    <div
      className={`app-shell ${desktop ? 'desktop' : 'mobile'} detent-${detent} ${
        navigating ? 'navigating' : ''
      }`}
      style={
        {
          '--sheet-offset': desktop
            ? '16px'
            : detent === 'peek'
              ? '128px'
              : detent === 'half'
                ? 'calc(46vh + 12px)'
                : 'calc(90vh + 12px)',
        } as CSSProperties
      }
    >
      <MapCanvas
        appearance={appearance}
        origin={origin}
        destination={destination}
        stops={mapStops}
        userPosition={userPosition}
        userHeading={userHeading}
        corridorStops={
          mode === 'addStop' || mode === 'stopPreview'
            ? rankedStops.map((stop) => stop.place)
            : []
        }
        previewStop={preview?.place ?? null}
        layers={layers}
        fitToken={fitToken}
        followUser={followUser}
        recenterToken={recenterToken}
        fitPadding={{
          top: navigating ? 140 : 120,
          bottom: desktop ? 48 : detent === 'half' ? 340 : 220,
          left: desktop ? 420 : 48,
          right: 48,
        }}
        onUserPan={() => {
          followPaused.current = true
          setFollowUser(false)
        }}
      />

      {navigating && upcoming && (
        <div className="maneuver-banner" data-testid="maneuver-banner">
          <div className="maneuver-symbol">{maneuverSymbol(upcoming)}</div>
          <div>
            <strong>{upcoming.instruction}</strong>
            <div className="tabular maneuver-distance">{formatDistance(upcoming.distanceMeters)}</div>
          </div>
        </div>
      )}

      {navigating && live.status !== 'granted' && (
        <div className="location-banner glass" data-testid="location-banner">
          <span>{navigationLocationMessage(live.status)}</span>
          {showLocationRetry && (
            <button className="ghost-btn" data-testid="location-retry-nav" onClick={live.retry}>
              Retry
            </button>
          )}
        </div>
      )}

      <div className="top-tools">
        {userPosition && (!followUser || !navigating) && (
          <button
            className={`${navigating ? 'recenter-btn' : 'icon-btn'} glass`}
            data-testid="recenter-button"
            onClick={recenter}
            aria-label={navigating ? 'Recenter' : 'Locate'}
          >
            {navigating ? 'Recenter' : '⌖'}
          </button>
        )}
        <button className="icon-btn glass" onClick={toggleAppearance} aria-label="Toggle appearance">
          {appearance === 'dark' ? '☀︎' : '☾'}
        </button>
      </div>

      {desktop ? (
        <aside className="desktop-sidebar glass">
          <div className="sidebar-body">{panel}</div>
        </aside>
      ) : (
        <BottomSheet
          detent={detent}
          onDetentChange={setDetent}
          footer={
            mode === 'preview' && activeRoute ? (
              <div className="preview-footer" data-testid="preview-footer">
                <div className="muted tabular">
                  {formatDuration(activeRoute.durationSeconds)} · {formatDistance(activeRoute.distanceMeters)}
                </div>
                <button
                  className="add-btn preview-add-stop"
                  data-testid="preview-add-stop-footer"
                  onClick={openAddStop}
                >
                  Add Stop
                </button>
                <button className="go-btn" data-testid="go-button-footer" onClick={startNavigation}>
                  Go
                </button>
              </div>
            ) : detent === 'full' ? (
              <div className="sheet-attrib" data-testid="sheet-attrib">
                <a
                  href="https://www.openstreetmap.org/copyright"
                  target="_blank"
                  rel="noreferrer"
                >
                  © OpenStreetMap contributors
                </a>
                <span>OSRM</span>
              </div>
            ) : null
          }
        >
          {panel}
        </BottomSheet>
      )}

      <div className="attrib-badge glass" data-testid="attrib-badge">
        <a
          href="https://www.openstreetmap.org/copyright"
          target="_blank"
          rel="noreferrer"
        >
          © OpenStreetMap contributors
        </a>
        <span>OSRM</span>
      </div>

      {toast && (
        <div className="toast tabular" data-testid="toast">
          <span className="toast-icon" aria-hidden>
            ●
          </span>
          {toast}
        </div>
      )}
    </div>
  )
}
