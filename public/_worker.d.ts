export const OVERPASS_HOSTS: string[]

export const API_LIMITS: {
  maxQueryLength: number
  maxQueryParams: number
  maxWaypoints: number
  minWaypoints: number
  maxPhotonLimit: number
  maxNominatimLimit: number
  maxSearchQueryLength: number
  overpassBodyBytes: number
  overpassTimeoutMax: number
  overpassOutLimitMax: number
  overpassBboxMaxSpan: number
  cacheTtlSeconds: number
  rateWindowMs: number
  rateLimitGet: number
  rateLimitPost: number
}

export const CONTENT_SECURITY_POLICY: string

export function resetRateLimitForTests(): void

export function validateApiRequest(
  method: string,
  url: URL,
): { status: number; error?: string; allow?: string; route?: string } | null

export function extractOverpassQuery(bodyText: string, contentType: string | null): string | null

export function validateOverpassQuery(query: string | null): string | null

export function approxLocationFromRequest(request: Request): {
  available: boolean
  latitude?: number
  longitude?: number
  city?: string
  region?: string
  country?: string
}

declare const worker: {
  fetch(
    request: Request,
    env: { ASSETS: { fetch: (request: Request) => Promise<Response> } },
    ctx?: { waitUntil?: (promise: Promise<unknown>) => void },
  ): Promise<Response>
}

export default worker
