import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import worker, {
  API_LIMITS,
  OVERPASS_HOSTS,
  extractOverpassQuery,
  resetRateLimitForTests,
  validateOverpassQuery,
} from '../../public/_worker.js'

const VALID_OVERPASS = '[out:json][timeout:12];(nwr["amenity"="fuel"](37.77,-122.43,37.79,-122.40););out center 40;'

type FetchCall = { url: string; init?: RequestInit }

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

function request(path: string, init: RequestInit = {}, ip = '203.0.113.10') {
  const headers = new Headers(init.headers)
  if (!headers.has('CF-Connecting-IP')) headers.set('CF-Connecting-IP', ip)
  return new Request(`https://haloway.test${path}`, { ...init, headers })
}

async function invoke(path: string, init: RequestInit = {}, ip?: string) {
  return worker.fetch(request(path, init, ip), {
    ASSETS: { fetch: async () => new Response('asset', { status: 200 }) },
  })
}

describe('pages worker proxy hardening', () => {
  const originalFetch = globalThis.fetch
  let calls: FetchCall[]

  beforeEach(() => {
    resetRateLimitForTests()
    calls = []
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      calls.push({ url, init })
      if (url.includes('overpass')) return jsonResponse({ elements: [] })
      if (url.includes('photon')) return jsonResponse({ type: 'FeatureCollection', features: [] })
      if (url.includes('nominatim')) return jsonResponse([])
      return jsonResponse({ code: 'Ok', routes: [] })
    }) as typeof fetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.restoreAllMocks()
  })

  it('allows the OSRM driving route path and rejects other methods or paths', async () => {
    const ok = await invoke('/api/osrm/route/v1/driving/-122.41,37.78;-122.42,37.79?overview=full&geometries=geojson&steps=true&alternatives=false')
    expect(ok.status).toBe(200)
    expect(ok.headers.get('Content-Type')).toBe('application/json; charset=utf-8')
    expect(ok.headers.get('X-Content-Type-Options')).toBe('nosniff')

    const method = await invoke('/api/osrm/route/v1/driving/-122.41,37.78;-122.42,37.79', { method: 'POST' })
    expect(method.status).toBe(405)
    expect(await method.json()).toEqual({ error: 'Method not allowed' })

    const path = await invoke('/api/osrm/nearest/v1/driving/-122.41,37.78')
    expect(path.status).toBe(400)
  })

  it('rejects invalid OSRM coordinates and waypoint overflow', async () => {
    const bad = await invoke('/api/osrm/route/v1/driving/not-a-coord;-122.42,37.79')
    expect(bad.status).toBe(400)

    const tooMany = Array.from({ length: API_LIMITS.maxWaypoints + 1 }, (_, i) => `-122.4${i % 10},37.78`).join(';')
    const overflow = await invoke(`/api/osrm/route/v1/driving/${tooMany}`)
    expect(overflow.status).toBe(400)
  })

  it('allowlists Photon and Nominatim GET endpoints and validates params', async () => {
    expect((await invoke('/api/photon/api?q=cafe&limit=6')).status).toBe(200)
    expect((await invoke('/api/photon/api/?q=cafe&lat=37.78&lon=-122.41&limit=6')).status).toBe(200)
    expect((await invoke('/api/photon/reverse?lat=37.78&lon=-122.41')).status).toBe(200)
    expect((await invoke('/api/nominatim/search?q=cafe&format=json&limit=6')).status).toBe(200)
    expect((await invoke('/api/nominatim/reverse?lat=37.78&lon=-122.41&format=json')).status).toBe(200)

    expect((await invoke('/api/photon/api?q=cafe&limit=99')).status).toBe(400)
    expect((await invoke('/api/photon/reverse?lat=999&lon=-122.41')).status).toBe(400)
    expect((await invoke('/api/photon/api?q=cafe&foo=1')).status).toBe(400)
    expect((await invoke('/api/nominatim/search?q=cafe&limit=50')).status).toBe(400)
    expect((await invoke('/api/photon/status')).status).toBe(404)
    expect((await invoke('/api/nominatim/lookup?osm_ids=N1')).status).toBe(404)
    expect((await invoke('/api/photon/api?q=cafe', { method: 'POST' })).status).toBe(405)
  })

  it('rejects oversized query strings', async () => {
    const q = 'a'.repeat(API_LIMITS.maxQueryLength + 10)
    const response = await invoke(`/api/photon/api?q=${q}`)
    expect(response.status).toBe(400)
  })

  it('accepts a valid Overpass POST and rejects GET, bad queries, and oversized bodies', async () => {
    const ok = await invoke('/api/overpass', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: `data=${encodeURIComponent(VALID_OVERPASS)}`,
    })
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ elements: [] })

    expect((await invoke('/api/overpass')).status).toBe(405)

    const unbounded = await invoke('/api/overpass', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: `data=${encodeURIComponent('[out:json][timeout:12];(nwr["amenity"="fuel"](37.77,-122.43,37.79,-122.40););out;')}`,
    })
    expect(unbounded.status).toBe(400)

    const huge = 'x'.repeat(API_LIMITS.overpassBodyBytes + 1)
    const oversized = await invoke('/api/overpass', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'Content-Length': String(huge.length),
      },
      body: huge,
    })
    expect(oversized.status).toBe(413)
    expect(await oversized.json()).toEqual({ error: 'Request body too large' })
  })

  it('returns 429 with Retry-After after the per-IP window is exceeded', async () => {
    const ip = '198.51.100.20'
    let last = new Response()
    for (let i = 0; i < API_LIMITS.rateLimitGet + 1; i += 1) {
      last = await invoke('/api/osrm/route/v1/driving/-122.41,37.78;-122.42,37.79?overview=full', {}, ip)
    }
    expect(last.status).toBe(429)
    expect(last.headers.get('Retry-After')).toBeTruthy()
    expect(await last.json()).toEqual({ error: 'Too many requests' })
  })

  it('rejects non-JSON upstream responses and 3xx redirects', async () => {
    globalThis.fetch = vi.fn(async () => new Response('<html>nope</html>', { status: 200 })) as typeof fetch
    const nonJson = await invoke('/api/osrm/route/v1/driving/-122.41,37.78;-122.42,37.79?overview=full')
    expect(nonJson.status).toBe(502)
    expect(await nonJson.json()).toEqual({ error: 'Upstream returned non-JSON' })

    globalThis.fetch = vi.fn(async () => new Response('', { status: 302, headers: { Location: 'https://example.test' } })) as typeof fetch
    const redirect = await invoke('/api/nominatim/reverse?lat=37.78&lon=-122.41&format=json')
    expect(redirect.status).toBe(502)
    expect(await redirect.json()).toEqual({ error: 'Upstream redirect rejected' })
  })

  it('aborts losing Overpass mirror fetches after the first non-empty JSON response', async () => {
    const aborted: string[] = []
    const fetched: string[] = []
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      fetched.push(url)
      const signal = init?.signal
      if (url.includes('lz4.overpass-api.de')) {
        return jsonResponse({ elements: [{ type: 'node', id: 1 }] })
      }
      return await new Promise<Response>((resolve, reject) => {
        const timer = setTimeout(() => resolve(jsonResponse({ elements: [] })), 1000)
        signal?.addEventListener('abort', () => {
          clearTimeout(timer)
          aborted.push(url)
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
        })
      })
    }) as typeof fetch

    const response = await invoke('/api/overpass', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: `data=${encodeURIComponent(VALID_OVERPASS)}`,
    })
    expect(response.status).toBe(200)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(aborted.length).toBeGreaterThan(0)
    expect(fetched.every((url) => /overpass-api\.de|overpass\.private\.coffee|overpass\.kumi\.systems/.test(url))).toBe(true)
    expect(fetched.some((url) => url.includes('overpass.osm.ch'))).toBe(false)
  })

  it('keeps only global Overpass mirrors and excludes regional-only hosts', () => {
    expect(OVERPASS_HOSTS).toEqual([
      'https://lz4.overpass-api.de',
      'https://overpass-api.de',
      'https://overpass.private.coffee',
      'https://overpass.kumi.systems',
    ])
    expect(OVERPASS_HOSTS.some((host) => host.includes('overpass.osm.ch'))).toBe(false)
    expect(OVERPASS_HOSTS.some((host) => /osm\.ch|openstreetmap\.ie|atownsend|maprva|osm\.lat|bbbike/.test(host))).toBe(
      false,
    )
  })

  it('waits for a non-empty global Overpass response when a faster mirror returns empty elements', async () => {
    const aborted: string[] = []
    const completed: string[] = []
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const signal = init?.signal
      if (url.includes('lz4.overpass-api.de')) {
        completed.push(url)
        return jsonResponse({ elements: [] })
      }
      if (url.includes('https://overpass-api.de/')) {
        return await new Promise<Response>((resolve, reject) => {
          let settled = false
          const timer = setTimeout(() => {
            settled = true
            completed.push(url)
            resolve(jsonResponse({ elements: [{ type: 'node', id: 42, lat: 37.78, lon: -122.41 }] }))
          }, 80)
          signal?.addEventListener('abort', () => {
            if (settled) return
            clearTimeout(timer)
            aborted.push(url)
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
          })
        })
      }
      return await new Promise<Response>((resolve, reject) => {
        let settled = false
        const timer = setTimeout(() => {
          settled = true
          completed.push(url)
          resolve(jsonResponse({ elements: [] }))
        }, 1000)
        signal?.addEventListener('abort', () => {
          if (settled) return
          clearTimeout(timer)
          aborted.push(url)
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
        })
      })
    }) as typeof fetch

    const response = await invoke('/api/overpass', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: `data=${encodeURIComponent(VALID_OVERPASS)}`,
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      elements: [{ type: 'node', id: 42, lat: 37.78, lon: -122.41 }],
    })
    expect(completed.some((url) => url.includes('https://overpass-api.de/'))).toBe(true)
    expect(aborted.some((url) => url.includes('https://overpass-api.de/'))).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(aborted.length).toBeGreaterThan(0)
  })

  it('returns a clean empty Overpass payload when every mirror finishes with no elements', async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('lz4.overpass-api.de')) return jsonResponse({ elements: [] })
      if (url.includes('overpass')) {
        await new Promise((resolve) => setTimeout(resolve, 20))
        return jsonResponse({ elements: [] })
      }
      return jsonResponse({ elements: [] })
    }) as typeof fetch

    const response = await invoke('/api/overpass', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: `data=${encodeURIComponent(VALID_OVERPASS)}`,
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ elements: [] })
  })

  it('serves GET /api/approx-location from request.cf with no-store JSON and rejects other methods', async () => {
    const cfRequest = request('/api/approx-location')
    Object.defineProperty(cfRequest, 'cf', {
      value: {
        latitude: '41.8781',
        longitude: '-87.6298',
        city: 'Chicago',
        region: 'Illinois',
        country: 'US',
      },
    })
    const ok = await worker.fetch(cfRequest, {
      ASSETS: { fetch: async () => new Response('asset', { status: 200 }) },
    })
    expect(ok.status).toBe(200)
    expect(ok.headers.get('Content-Type')).toBe('application/json; charset=utf-8')
    expect(ok.headers.get('Cache-Control')).toBe('no-store')
    expect(ok.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(ok.headers.get('Content-Security-Policy')).toContain("default-src 'self'")
    expect(await ok.json()).toEqual({
      available: true,
      latitude: 41.8781,
      longitude: -87.6298,
      city: 'Chicago',
      region: 'Illinois',
      country: 'US',
    })
    expect(calls).toEqual([])

    const missing = await invoke('/api/approx-location')
    expect(missing.status).toBe(200)
    expect(await missing.json()).toEqual({ available: false })
    expect(missing.headers.get('Cache-Control')).toBe('no-store')

    const method = await invoke('/api/approx-location', { method: 'POST' })
    expect(method.status).toBe(405)
    expect(await method.json()).toEqual({ error: 'Method not allowed' })
  })

  it('rate-limits /api/approx-location with the shared per-IP GET window', async () => {
    const ip = '198.51.100.77'
    let last = new Response()
    for (let i = 0; i < API_LIMITS.rateLimitGet + 1; i += 1) {
      last = await invoke('/api/approx-location', {}, ip)
    }
    expect(last.status).toBe(429)
    expect(last.headers.get('Retry-After')).toBeTruthy()
  })

  it('adds security headers to API and static asset responses', async () => {
    const api = await invoke('/api/photon/api?q=park&limit=5')
    expect(api.headers.get('Content-Security-Policy')).toContain("default-src 'self'")
    expect(api.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin')
    expect(api.headers.get('Permissions-Policy')).toContain('geolocation=(self)')

    const asset = await worker.fetch(new Request('https://haloway.test/waitlist'), {
      ASSETS: { fetch: async () => new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } }) },
    })
    expect(asset.headers.get('Content-Security-Policy')).toContain("script-src 'self'")
    expect(asset.headers.get('X-Content-Type-Options')).toBe('nosniff')
  })
})

describe('Overpass query validation helpers', () => {
  it('extracts form-encoded data and enforces timeout, output, and structure rules', () => {
    expect(extractOverpassQuery(`data=${encodeURIComponent(VALID_OVERPASS)}`, 'application/x-www-form-urlencoded')).toBe(
      VALID_OVERPASS,
    )
    expect(validateOverpassQuery(VALID_OVERPASS)).toBeNull()
    expect(validateOverpassQuery('[out:json][timeout:30];(nwr["amenity"="fuel"](37.77,-122.43,37.79,-122.40););out center 40;')).toMatch(
      /timeout/,
    )
    expect(validateOverpassQuery('[out:json][timeout:12];(nwr["amenity"="fuel"](37.77,-122.43,37.79,-122.40););out center 500;')).toMatch(
      /limit/,
    )
    expect(validateOverpassQuery('[out:xml][timeout:12];(nwr["amenity"="fuel"](37.77,-122.43,37.79,-122.40););out center 40;')).toMatch(
      /JSON/,
    )
    expect(validateOverpassQuery('[out:json][timeout:12];node(1);out center 40;')).toMatch(/structure|filter|unsupported/)
  })
})
