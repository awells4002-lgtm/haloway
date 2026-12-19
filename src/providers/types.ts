import type { LngLat, Place, PoiCategory, RouteResult } from '../types/navigation'

export type GeocodeOptions = {
  proximity?: LngLat
  limit?: number
  signal?: AbortSignal
}

export type RouteRequest = {
  waypoints: LngLat[]
  alternatives?: boolean
  signal?: AbortSignal
}

export type PoiSearchRequest = {
  remainingCoordinates: [number, number][]
  category?: PoiCategory
  query?: string
  signal?: AbortSignal
}

export interface RoutingProvider {
  readonly id: string
  route(request: RouteRequest): Promise<RouteResult>
}

export interface GeocodingProvider {
  readonly id: string
  autocomplete(query: string, options?: GeocodeOptions): Promise<Place[]>
  reverse?(coordinate: LngLat, signal?: AbortSignal): Promise<Place | null>
}

export interface PoiProvider {
  readonly id: string
  search(request: PoiSearchRequest): Promise<Place[]>
}

export type AppProviders = {
  routing: RoutingProvider
  geocoding: GeocodingProvider
  poi: PoiProvider
}
