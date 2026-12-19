import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import worker, {
  WAITLIST_LIMITS,
  createMemoryWaitlistDb,
  resetRateLimitForTests,
  resetWaitlistForTests,
} from '../../public/_worker.js'

type WaitlistEnv = {
  ASSETS: { fetch: (request: Request) => Promise<Response> }
  WAITLIST_DB: ReturnType<typeof createMemoryWaitlistDb>
  WAITLIST_COOKIE_SECRET?: string
}

function assets() {
  return {
    fetch: async (request: Request) => {
      const url = new URL(request.url)
      if (url.pathname === '/index.html' || url.pathname === '/' || url.pathname === '/waitlist' || url.pathname === '/privacy') {
        return new Response('<html>Haloway app</html>', { status: 200, headers: { 'Content-Type': 'text/html' } })
      }
      return new Response('asset', { status: 200 })
    },
  }
}

function request(path: string, init: RequestInit = {}, ip = '203.0.113.40') {
  const headers = new Headers(init.headers)
  if (!headers.has('CF-Connecting-IP')) headers.set('CF-Connecting-IP', ip)
  return new Request(`https://haloway.test${path}`, { ...init, headers })
}

async function invoke(path: string, init: RequestInit = {}, env?: Partial<WaitlistEnv>, ip?: string) {
  const db = env?.WAITLIST_DB ?? createMemoryWaitlistDb()
  return worker.fetch(request(path, init, ip), {
    ASSETS: assets(),
    WAITLIST_DB: db,
    WAITLIST_COOKIE_SECRET: env?.WAITLIST_COOKIE_SECRET,
  })
}

function cookieFrom(response: Response) {
  const header = response.headers.get('Set-Cookie') || ''
  return header.split(';')[0]
}

describe('waitlist API and cookie gating', () => {
  let db: ReturnType<typeof createMemoryWaitlistDb>

  beforeEach(() => {
    resetRateLimitForTests()
    resetWaitlistForTests()
    db = createMemoryWaitlistDb()
  })

  afterEach(() => {
    resetWaitlistForTests()
  })

  it('creates a normalized signup, sets the unlock cookie, and returns 201', async () => {
    const response = await invoke(
      '/api/waitlist',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: '  Driver@Example.COM ' }),
      },
      { WAITLIST_DB: db, WAITLIST_COOKIE_SECRET: 'test-secret' },
    )
    expect(response.status).toBe(201)
    expect(response.headers.get('Content-Type')).toBe('application/json; charset=utf-8')
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(response.headers.get('Content-Security-Policy')).toContain("default-src 'self'")
    const payload = await response.json()
    expect(payload).toMatchObject({ ok: true, alreadyJoined: false, favoriteStop: null })
    expect(payload.referralCode).toMatch(/^[A-Za-z0-9]{8}$/)
    expect(db.rows).toHaveLength(1)
    expect(db.rows[0].email).toBe('driver@example.com')
    expect(db.rows[0].marketing_opt_in).toBe(1)

    const cookie = response.headers.get('Set-Cookie') || ''
    expect(cookie).toContain('haloway_beta_access=')
    expect(cookie).toContain('HttpOnly')
    expect(cookie).toContain('SameSite=Lax')
    expect(cookie).toContain('Path=/')
    expect(cookie).toContain('Max-Age=2592000')
    expect(cookie).toContain('Secure')
  })

  it('re-unlocks an existing email without creating a duplicate row', async () => {
    const first = await invoke(
      '/api/waitlist',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'repeat@example.com' }),
      },
      { WAITLIST_DB: db },
    )
    const created = await first.json()
    const second = await invoke(
      '/api/waitlist',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'REPEAT@example.com' }),
      },
      { WAITLIST_DB: db },
    )
    expect(second.status).toBe(200)
    expect(await second.json()).toEqual({
      ok: true,
      alreadyJoined: true,
      referralCode: created.referralCode,
      favoriteStop: null,
    })
    expect(db.rows).toHaveLength(1)
    expect(second.headers.get('Set-Cookie')).toContain('haloway_beta_access=')
  })

  it('rejects invalid email, non-POST methods, invalid JSON, and oversized bodies', async () => {
    const invalid = await invoke(
      '/api/waitlist',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'not-an-email' }),
      },
      { WAITLIST_DB: db },
    )
    expect(invalid.status).toBe(400)

    const method = await invoke('/api/waitlist', { method: 'GET' }, { WAITLIST_DB: db })
    expect(method.status).toBe(405)

    const badJson = await invoke(
      '/api/waitlist',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{nope' },
      { WAITLIST_DB: db },
    )
    expect(badJson.status).toBe(400)

    const oversized = await invoke(
      '/api/waitlist',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'ok@example.com', pad: 'x'.repeat(WAITLIST_LIMITS.bodyBytes) }),
      },
      { WAITLIST_DB: db },
    )
    expect(oversized.status).toBe(413)
  })

  it('rate-limits waitlist endpoints per IP with Retry-After', async () => {
    const ip = '198.51.100.20'
    let last = new Response()
    for (let i = 0; i < WAITLIST_LIMITS.rateLimit + 1; i += 1) {
      last = await invoke('/api/waitlist/status', {}, { WAITLIST_DB: db }, ip)
    }
    expect(last.status).toBe(429)
    expect(last.headers.get('Retry-After')).toBeTruthy()
    expect(await last.json()).toEqual({ error: 'Too many requests' })
  })

  it('stores a valid ?ref= code and ignores invalid or self-referrals', async () => {
    const referrer = await invoke(
      '/api/waitlist',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'host@example.com' }),
      },
      { WAITLIST_DB: db },
    )
    const host = await referrer.json()

    const invited = await invoke(
      `/api/waitlist?ref=${host.referralCode}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'guest@example.com' }),
      },
      { WAITLIST_DB: db },
    )
    expect(invited.status).toBe(201)
    expect(db.rows.find((row) => row.email === 'guest@example.com')?.referred_by).toBe(host.referralCode)

    const invalid = await invoke(
      '/api/waitlist?ref=missing1',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'solo@example.com', ref: 'nope' }),
      },
      { WAITLIST_DB: db },
    )
    expect(invalid.status).toBe(201)
    expect(db.rows.find((row) => row.email === 'solo@example.com')?.referred_by).toBeNull()
  })

  it('updates favoriteStop for an unlocked cookie and rejects missing cookies', async () => {
    const signup = await invoke(
      '/api/waitlist',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'prefs@example.com' }),
      },
      { WAITLIST_DB: db },
    )
    const cookie = cookieFrom(signup)

    const unauthorized = await invoke(
      '/api/waitlist/preference',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ favoriteStop: 'coffee' }),
      },
      { WAITLIST_DB: db },
    )
    expect(unauthorized.status).toBe(401)

    const saved = await invoke(
      '/api/waitlist/preference',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ favoriteStop: 'ev' }),
      },
      { WAITLIST_DB: db },
    )
    expect(saved.status).toBe(200)
    expect(await saved.json()).toMatchObject({ ok: true, favoriteStop: 'ev' })

    const status = await invoke('/api/waitlist/status', { headers: { Cookie: cookie } }, { WAITLIST_DB: db })
    expect(status.headers.get('Cache-Control')).toBe('no-store')
    expect(await status.json()).toMatchObject({ unlocked: true, favoriteStop: 'ev' })
  })

  it('redirects locked / and /demo to /waitlist and serves the app when unlocked', async () => {
    const locked = await invoke('/?ref=Invite99', {}, { WAITLIST_DB: db })
    expect(locked.status).toBe(302)
    expect(locked.headers.get('Location')).toBe('/waitlist?ref=Invite99')

    const lockedDemo = await invoke('/demo', {}, { WAITLIST_DB: db })
    expect(lockedDemo.status).toBe(302)
    expect(lockedDemo.headers.get('Location')).toBe('/waitlist')

    const waitlist = await invoke('/waitlist', {}, { WAITLIST_DB: db })
    expect(waitlist.status).toBe(200)
    expect(await waitlist.text()).toContain('Haloway app')
    expect(waitlist.headers.get('Content-Security-Policy')).toContain("script-src 'self'")

    const privacy = await invoke('/privacy', {}, { WAITLIST_DB: db })
    expect(privacy.status).toBe(200)

    const signup = await invoke(
      '/api/waitlist',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'unlock@example.com' }),
      },
      { WAITLIST_DB: db },
    )
    const cookie = cookieFrom(signup)
    const unlocked = await invoke('/', { headers: { Cookie: cookie } }, { WAITLIST_DB: db })
    expect(unlocked.status).toBe(200)
    expect(await unlocked.text()).toContain('Haloway app')

    const unlockedDemo = await invoke('/demo', { headers: { Cookie: cookie } }, { WAITLIST_DB: db })
    expect(unlockedDemo.status).toBe(200)
  })

  it('rejects tampered signed cookies', async () => {
    const signup = await invoke(
      '/api/waitlist',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'signed@example.com' }),
      },
      { WAITLIST_DB: db, WAITLIST_COOKIE_SECRET: 'test-secret' },
    )
    const cookie = cookieFrom(signup).replace(/.$/, 'x')
    const locked = await invoke('/', { headers: { Cookie: cookie } }, { WAITLIST_DB: db, WAITLIST_COOKIE_SECRET: 'test-secret' })
    expect(locked.status).toBe(302)
  })
})
