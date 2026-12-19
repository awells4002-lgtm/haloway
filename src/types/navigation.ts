export type LngLat = {
  lng: number
  lat: number
}

export type PoiCategory = 'gas' | 'coffee' | 'food' | 'groceries' | 'ev'

export type Place = {
  id: string
  name: string
  address?: string
  coordinate: LngLat
  category?: PoiCategory
}

export type Maneuver = {
  id: string
  instruction: string
  type: string
  modifier?: string
  name: string
  distanceMeters: number
  durationSeconds: number
  location: LngLat
}

export type RouteLeg = {
  distanceMeters: number
  durationSeconds: number
  coordinates: [number, number][]
  maneuvers: Maneuver[]
}

export type RoutePlan = {
  id: string
  distanceMeters: number
  durationSeconds: number
  coordinates: [number, number][]
  legs: RouteLeg[]
  waypoints: LngLat[]
}

export type RouteResult = {
  routes: RoutePlan[]
}

export type WaypointStop = {
  id: string
  place: Place
  completed: boolean
}

export type CorridorMatch = {
  place: Place
  offRouteMiles: number
}

export type RankedStop = CorridorMatch & {
  addedSeconds: number
  insertIndex: number
}

export type AppMode = 'search' | 'preview' | 'active' | 'addStop' | 'stopPreview'

export type SheetDetent = 'peek' | 'half' | 'full'

export type Appearance = 'light' | 'dark'

export const POI_CATEGORIES: { id: PoiCategory; label: string }[] = [
  { id: 'gas', label: 'Gas' },
  { id: 'coffee', label: 'Coffee' },
  { id: 'food', label: 'Food' },
  { id: 'groceries', label: 'Groceries' },
  { id: 'ev', label: 'EV' },
]
