import type { LngLat, Place } from '../types/navigation'
import type { GeocodeOptions, GeocodingProvider } from './types'
import { fetchJson } from './http'

type PhotonFeature = {
  geometry: { coordinates: [number, number] }
  properties: {
    osm_id?: number
    osm_type?: string
    name?: string
    street?: string
    housenumber?: string
    city?: string
    state?: string
    country?: string
    postcode?: string
  }
}

type PhotonResponse = {
  features?: PhotonFeature[]
}

type NominatimResult = {
  place_id: number
  display_name: string
  lat: string
  lon: string
  name?: string
}

function photonPlace(feature: PhotonFeature, index: number): Place {
  const props = feature.properties
  const street = [props.housenumber, props.street].filter(Boolean).join(' ')
  const locality = [props.city, props.state].filter(Boolean).join(', ')
  const name = props.name || street || locality || 'Dropped pin'
  const address = [street && street !== name ? street : null, locality, props.country]
    .filter(Boolean)
    .join(', ')
  return {
    id: `photon-${props.osm_type ?? 'x'}-${props.osm_id ?? index}`,
    name,
    address: address || undefined,
    coordinate: {
      lng: feature.geometry.coordinates[0],
      lat: feature.geometry.coordinates[1],
    },
  }
}

function nominatimPlace(result: NominatimResult): Place {
  const [name, ...rest] = result.display_name.split(',').map((part) => part.trim())
  return {
    id: `nominatim-${result.place_id}`,
    name: result.name || name || 'Place',
    address: rest.join(', ') || result.display_name,
    coordinate: { lng: Number(result.lon), lat: Number(result.lat) },
  }
}

export class PhotonGeocodingProvider implements GeocodingProvider {
  readonly id = 'photon-nominatim'
  private readonly photonUrl: string
  private readonly nominatimUrl: string

  constructor(photonUrl = '/api/photon', nominatimUrl = '/api/nominatim') {
    this.photonUrl = photonUrl
    this.nominatimUrl = nominatimUrl
  }

  async autocomplete(query: string, options: GeocodeOptions = {}): Promise<Place[]> {
    const trimmed = query.trim()
    if (trimmed.length < 2) return []
    const limit = options.limit ?? 6

    try {
      const params = new URLSearchParams({
        q: trimmed,
        limit: String(limit),
      })
      if (options.proximity) {
        params.set('lat', String(options.proximity.lat))
        params.set('lon', String(options.proximity.lng))
      }
      const payload = await fetchJson<PhotonResponse>(
        `${this.photonUrl}/api/?${params.toString()}`,
        { signal: options.signal },
        8000,
      )
      const places = (payload.features ?? []).map(photonPlace)
      if (places.length > 0) return places
    } catch {
      // Fall through to Nominatim.
    }

    const params = new URLSearchParams({
      q: trimmed,
      format: 'json',
      addressdetails: '0',
      limit: String(limit),
    })
    const results = await fetchJson<NominatimResult[]>(
      `${this.nominatimUrl}/search?${params.toString()}`,
      { signal: options.signal },
      8000,
    )
    return results.map(nominatimPlace)
  }

  async reverse(coordinate: LngLat, signal?: AbortSignal): Promise<Place | null> {
    try {
      const params = new URLSearchParams({
        lat: String(coordinate.lat),
        lon: String(coordinate.lng),
        format: 'json',
      })
      const result = await fetchJson<NominatimResult>(
        `${this.nominatimUrl}/reverse?${params.toString()}`,
        { signal },
        8000,
      )
      return nominatimPlace(result)
    } catch {
      return {
        id: `pin-${coordinate.lat.toFixed(5)}-${coordinate.lng.toFixed(5)}`,
        name: 'Current Location',
        coordinate,
      }
    }
  }
}
