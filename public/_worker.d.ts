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

export const WAITLIST_LIMITS: {
  bodyBytes: number
  preferenceBodyBytes: number
  emailMaxLength: number
  rateWindowMs: number
  rateLimit: number
  cookieName: string
  cookieMaxAge: number
  referralCodeLength: number
}

export const FAVORITE_STOPS: string[]

export const CONTENT_SECURITY_POLICY: string

export function resetRateLimitForTests(): void

export function resetWaitlistForTests(): void

export function createMemoryWaitlistDb(): {
  rows: Array<Record<string, unknown>>
  reset: () => void
  prepare: (sql: string) => {
    bind: (...params: unknown[]) => {
      first: () => Promise<Record<string, unknown> | null>
      run: () => Promise<{ success: boolean; meta: { changes: number } }>
      all: () => Promise<{ results: Array<Record<string, unknown>> }>
    }
  }
}

export function isValidWaitlistEmail(value: unknown): boolean

export function verifyBetaAccessCookie(
  request: Request,
  env?: { WAITLIST_COOKIE_SECRET?: string },
): Promise<{ scope: 'member' | 'demo'; referralCode?: string; issuedAt: number } | null>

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
    env: {
      ASSETS: { fetch: (request: Request) => Promise<Response> }
      WAITLIST_DB?: ReturnType<typeof createMemoryWaitlistDb>
      WAITLIST_COOKIE_SECRET?: string
      WAITLIST_ALLOW_MEMORY?: boolean | string
    },
    ctx?: { waitUntil?: (promise: Promise<unknown>) => void },
  ): Promise<Response>
}

export default worker
