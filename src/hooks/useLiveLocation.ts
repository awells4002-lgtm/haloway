import { useCallback, useEffect, useState } from 'react'
import type { LngLat } from '../types/navigation'
import { isHeadingValid } from '../geo/tracking'

export type LocationStatus = 'pending' | 'granted' | 'denied' | 'unavailable'

export type LiveFix = {
  coordinate: LngLat
  heading: number | null
  accuracy: number | null
}

const WATCH_OPTIONS: PositionOptions = {
  enableHighAccuracy: true,
  maximumAge: 2000,
  timeout: 10000,
}

export function useLiveLocation() {
  const [status, setStatus] = useState<LocationStatus>('pending')
  const [fix, setFix] = useState<LiveFix | null>(null)
  const [watchEpoch, setWatchEpoch] = useState(0)

  const retry = useCallback(() => {
    setStatus('pending')
    setWatchEpoch((value) => value + 1)
  }, [])

  useEffect(() => {
    if (!navigator.geolocation) {
      setStatus('unavailable')
      return
    }

    setStatus((current) => (current === 'granted' ? current : 'pending'))
    const watchId = navigator.geolocation.watchPosition(
      (position) => {
        const heading = position.coords.heading
        setFix({
          coordinate: {
            lng: position.coords.longitude,
            lat: position.coords.latitude,
          },
          heading: isHeadingValid(heading) ? heading : null,
          accuracy: Number.isFinite(position.coords.accuracy) ? position.coords.accuracy : null,
        })
        setStatus('granted')
      },
      (error) => {
        setStatus(error.code === error.PERMISSION_DENIED ? 'denied' : 'unavailable')
      },
      WATCH_OPTIONS,
    )

    return () => navigator.geolocation.clearWatch(watchId)
  }, [watchEpoch])

  return { status, fix, retry }
}

export function locationStatusMessage(status: LocationStatus): string {
  if (status === 'pending') return 'Finding your location…'
  if (status === 'granted') return 'Live location on.'
  if (status === 'denied') {
    return 'Location permission denied. Route planning still works — retry location or pick a preset.'
  }
  return 'Location unavailable. Route planning still works — retry or pick a preset.'
}

export function navigationLocationMessage(status: LocationStatus): string {
  if (status === 'pending') return 'Finding your location…'
  if (status === 'denied') return 'Location denied. Retry to follow live GPS.'
  return 'Location unavailable. Retry to follow live GPS.'
}
