import { OsrmRoutingProvider } from './osrmRouting'
import { PhotonGeocodingProvider } from './photonGeocoding'
import { OverpassPoiProvider } from './overpassPoi'
import type { AppProviders } from './types'

export function createDefaultProviders(): AppProviders {
  return {
    routing: new OsrmRoutingProvider(),
    geocoding: new PhotonGeocodingProvider(),
    poi: new OverpassPoiProvider(),
  }
}

export type { AppProviders, GeocodingProvider, PoiProvider, RoutingProvider } from './types'
