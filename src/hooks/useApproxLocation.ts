import { useEffect, useState } from 'react'
import type { ApproxLocation } from '../geo/openingView'

export function useApproxLocation() {
  const [approx, setApprox] = useState<ApproxLocation | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    void fetch('/api/approx-location', { signal: controller.signal, cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) {
          setApprox({ available: false })
          return
        }
        const payload = (await response.json()) as ApproxLocation
        setApprox(payload && payload.available ? payload : { available: false })
      })
      .catch(() => {
        if (!controller.signal.aborted) setApprox({ available: false })
      })
    return () => controller.abort()
  }, [])

  return approx
}
