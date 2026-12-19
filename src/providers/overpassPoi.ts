import type { Place, PoiCategory } from '../types/navigation'
import { boundingBoxForLine, chunkRouteBoundingBoxes, type BBox } from '../geo/corridor'
import type { PoiProvider, PoiSearchRequest } from './types'
import { fetchText, HttpError, sleep } from './http'

type OverpassElement = {
  type: string
  id: number
  lat?: number
  lon?: number
  center?: { lat: number; lon: number }
  tags?: Record<string, string>
}

type OverpassResponse = {
  elements?: OverpassElement[]
}

const CATEGORY_FILTERS: Record<PoiCategory, string[]> = {
  gas: ['nwr["amenity"="fuel"]'],
  coffee: ['nwr["amenity"="cafe"]'],
  food: ['nwr["amenity"="restaurant"]', 'nwr["amenity"="fast_food"]'],
  groceries: ['nwr["shop"="supermarket"]', 'nwr["shop"="convenience"]', 'nwr["shop"="grocery"]'],
  ev: ['nwr["amenity"="charging_station"]'],
}

const MAX_QUERY_LENGTH = 64

export function sanitizeQuery(query: string): string {
  return query
    .trim()
    .slice(0, MAX_QUERY_LENGTH)
    .replace(/["\n\r]/g, '')
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function mergePlaces(primary: Place[], secondary: Place[]): Place[] {
  const merged = [...primary]
  for (const place of secondary) {
    const duplicate = merged.some(
      (existing) =>
        existing.id === place.id ||
        (Math.abs(existing.coordinate.lat - place.coordinate.lat) < 0.00025 &&
          Math.abs(existing.coordinate.lng - place.coordinate.lng) < 0.00025),
    )
    if (!duplicate) merged.push(place)
  }
  return merged
}

function bboxClause(box: BBox): string {
  return `${box.south},${box.west},${box.north},${box.east}`
}

function categoryFromTags(tags: Record<string, string> | undefined): PoiCategory | undefined {
  if (!tags) return undefined
  if (tags.amenity === 'fuel') return 'gas'
  if (tags.amenity === 'cafe') return 'coffee'
  if (tags.amenity === 'restaurant' || tags.amenity === 'fast_food') return 'food'
  if (tags.shop === 'supermarket' || tags.shop === 'convenience' || tags.shop === 'grocery') {
    return 'groceries'
  }
  if (tags.amenity === 'charging_station') return 'ev'
  return undefined
}

function elementPlace(element: OverpassElement): Place | null {
  const lat = element.lat ?? element.center?.lat
  const lon = element.lon ?? element.center?.lon
  if (lat == null || lon == null) return null
  const tags = element.tags ?? {}
  const name = tags.name || tags.brand || tags.operator || 'Unnamed place'
  const address = [tags['addr:housenumber'], tags['addr:street'], tags['addr:city']]
    .filter(Boolean)
    .join(' ')
  return {
    id: `osm-${element.type}-${element.id}`,
    name,
    address: address || undefined,
    coordinate: { lng: lon, lat },
    category: categoryFromTags(tags),
  }
}

export function buildQuery(request: PoiSearchRequest, box: BBox): string {
  const clause = bboxClause(box)
  const parts: string[] = []
  if (request.category) {
    for (const filter of CATEGORY_FILTERS[request.category]) {
      parts.push(`${filter}(${clause});`)
    }
  } else if (request.query) {
    const q = sanitizeQuery(request.query)
    if (q) {
      parts.push(`nwr["name"~"${q}",i](${clause});`)
      parts.push(`nwr["amenity"~"${q}",i](${clause});`)
      parts.push(`nwr["shop"~"${q}",i](${clause});`)
    }
  } else {
    for (const filters of Object.values(CATEGORY_FILTERS)) {
      for (const filter of filters) {
        parts.push(`${filter}(${clause});`)
      }
    }
  }

  return `[out:json][timeout:12];(${parts.join('')});out center 40;`
}

export class OverpassPoiProvider implements PoiProvider {
  readonly id = 'overpass'
  private readonly cache = new Map<string, Place[]>()
  private readonly endpoints: string[]

  constructor(endpoints = ['/api/overpass']) {
    this.endpoints = endpoints
  }

  async search(request: PoiSearchRequest): Promise<Place[]> {
    const fallbackPromise = this.photonFallback(request)
    const overpassPromise = this.searchOverpass(request).catch(() => [] as Place[])
    const [overpass, fallback] = await Promise.all([overpassPromise, fallbackPromise])
    return mergePlaces(overpass, fallback)
  }

  private async searchOverpass(request: PoiSearchRequest): Promise<Place[]> {
    const boxes = chunkRouteBoundingBoxes(request.remainingCoordinates)
    const collected = new Map<string, Place>()
    for (const box of boxes) {
      const places = await this.searchBox(request, box)
      for (const place of places) {
        collected.set(place.id, place)
      }
    }
    return [...collected.values()]
  }

  private async photonFallback(request: PoiSearchRequest): Promise<Place[]> {
    const query =
      request.query?.trim() ||
      (request.category === 'gas'
        ? 'gas station'
        : request.category === 'coffee'
          ? 'cafe'
          : request.category === 'food'
            ? 'restaurant'
            : request.category === 'groceries'
              ? 'supermarket'
              : request.category === 'ev'
                ? 'charging station'
                : '')
    if (!query || request.remainingCoordinates.length === 0) return []

    const last = request.remainingCoordinates.length - 1
    const sampleIndexes = [0, Math.floor(last * 0.25), Math.floor(last * 0.5), Math.floor(last * 0.75), last]
    const collected = new Map<string, Place>()

    for (const index of sampleIndexes) {
      const [lng, lat] = request.remainingCoordinates[index]
      const params = new URLSearchParams({
        q: query,
        lat: String(lat),
        lon: String(lng),
        limit: '15',
      })
      try {
        const payload = await fetch(
          `/api/photon/api/?${params.toString()}`,
          { signal: request.signal },
        )
        if (!payload.ok) continue
        const data = (await payload.json()) as {
          features?: {
            geometry: { coordinates: [number, number] }
            properties: { osm_id?: number; osm_type?: string; name?: string; city?: string }
          }[]
        }
        for (const [featureIndex, feature] of (data.features ?? []).entries()) {
          const id = `photon-poi-${feature.properties.osm_type ?? 'x'}-${feature.properties.osm_id ?? featureIndex}`
          collected.set(id, {
            id,
            name: feature.properties.name || query,
            address: feature.properties.city,
            coordinate: {
              lng: feature.geometry.coordinates[0],
              lat: feature.geometry.coordinates[1],
            },
            category: request.category,
          })
        }
      } catch {
        // Keep trying remaining sample points.
      }
    }

    const photonPlaces = [...collected.values()]
    const nominatimPlaces = await this.nominatimFallback(request, query)
    return mergePlaces(photonPlaces, nominatimPlaces)
  }

  private async nominatimFallback(request: PoiSearchRequest, query: string): Promise<Place[]> {
    const box = boundingBoxForLine(request.remainingCoordinates)
    const params = new URLSearchParams({
      q: query,
      format: 'json',
      limit: '20',
      bounded: '1',
      viewbox: `${box.west},${box.north},${box.east},${box.south}`,
    })
    try {
      const payload = await fetch(`/api/nominatim/search?${params.toString()}`, {
        signal: request.signal,
      })
      if (!payload.ok) return []
      const results = (await payload.json()) as {
        place_id: number
        display_name: string
        lat: string
        lon: string
        name?: string
      }[]
      return results.map((result) => ({
        id: `nominatim-poi-${result.place_id}`,
        name: result.name || result.display_name.split(',')[0] || query,
        address: result.display_name,
        coordinate: { lng: Number(result.lon), lat: Number(result.lat) },
        category: request.category,
      }))
    } catch {
      return []
    }
  }

  private cacheKey(request: PoiSearchRequest, box: BBox): string {
    return [
      request.category ?? '',
      (request.query ?? '').trim().toLowerCase(),
      box.south.toFixed(3),
      box.west.toFixed(3),
      box.north.toFixed(3),
      box.east.toFixed(3),
    ].join('|')
  }

  private async searchBox(request: PoiSearchRequest, box: BBox): Promise<Place[]> {
    const key = this.cacheKey(request, box)
    const cached = this.cache.get(key)
    if (cached) return cached

    const query = buildQuery(request, box)
    let lastError: unknown

    for (const endpoint of this.endpoints) {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const text = await fetchText(
            endpoint,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
              body: `data=${encodeURIComponent(query)}`,
              signal: request.signal,
            },
            25000,
          )
          if (!text.trim().startsWith('{')) {
            throw new Error('Overpass returned a non-JSON response')
          }
          const payload = JSON.parse(text) as OverpassResponse
          const places = (payload.elements ?? [])
            .map(elementPlace)
            .filter((place): place is Place => place !== null)
          if (places.length > 0) this.cache.set(key, places)
          return places
        } catch (error) {
          lastError = error
          const status = error instanceof HttpError ? error.status : 0
          if (status === 429 || status === 504 || status === 502) {
            await sleep(400 * (attempt + 1))
            continue
          }
          break
        }
      }
    }

    throw lastError instanceof Error ? lastError : new Error('Overpass lookup failed')
  }
}
