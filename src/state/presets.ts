import type { Place } from '../types/navigation'

export type RoutePreset = {
  id: string
  label: string
  origin: Place
  destination: Place
}

export const FALLBACK_ORIGIN: Place = {
  id: 'preset-harbor-origin',
  name: 'Harbor Market',
  address: 'Waterfront district',
  coordinate: { lng: -122.4075, lat: 37.7879 },
}

export const ROUTE_PRESETS: RoutePreset[] = [
  {
    id: 'harbor',
    label: 'Harbor Market → Cedar Gardens',
    origin: FALLBACK_ORIGIN,
    destination: {
      id: 'preset-harbor-dest',
      name: 'Cedar Gardens',
      address: 'West park loop',
      coordinate: { lng: -122.4862, lat: 37.7694 },
    },
  },
  {
    id: 'ridge',
    label: 'Ridge Campus → Hill Library',
    origin: {
      id: 'preset-ridge',
      name: 'Ridge Campus',
      address: 'South ridge road',
      coordinate: { lng: -122.009, lat: 37.3349 },
    },
    destination: {
      id: 'preset-hill',
      name: 'Hill Library',
      address: 'Campus oval',
      coordinate: { lng: -122.1697, lat: 37.4275 },
    },
  },
  {
    id: 'plaza',
    label: 'Midtown Plaza → North Meadow',
    origin: {
      id: 'preset-plaza',
      name: 'Midtown Plaza',
      address: 'Central avenue',
      coordinate: { lng: -73.9855, lat: 40.758 },
    },
    destination: {
      id: 'preset-meadow',
      name: 'North Meadow',
      address: 'Park drive',
      coordinate: { lng: -73.9654, lat: 40.7829 },
    },
  },
]
