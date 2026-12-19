import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import worker, {
  WAITLIST_LIMITS,
  createMemoryWaitlistDb,
  resetRateLimitForTests,
  resetWaitlistForTests,
} from '../../public/_worker.js'

type WaitlistEnv = {
  ASSETS: { fetch: (request: Request) => Promise<Response> }
  WAITLIST_DB?: ReturnType<typeof createMemoryWaitlistDb>
  WAITLIST_COOKIE_SECRET?: string
  WAITLIST_ALLOW_MEMORY?: boolean | string
}

const TEST_SECRET = 'test-secret'

function assets() {
  return {
    fetch: async (request: Request) => {
      const url = new URL(request.url)
      if (
        url.pathname === '/index.html' ||
        url.pathname === '/' ||
        url.pathname === '/waitlist' ||
        url.pathname === '/privacy' ||
        url.pathname === '/foo'
      ) {
        return new Response('<html>Haloway app</html>', { status: 200, headers: { 'Content-Type': 'text/html' } })
      }
      return new Response('asset', { status: 200 })
    },
  }
}

function request(path: string, init: RequestInit = {}, ip = '203.0.113.40', origin = 'https://haloway.test') {
  const headers = new Headers(init.headers)
  if (!headers.has('CF-Connecting-IP')) headers.set('CF-Connecting-IP', ip)
  return new Request(`${origin}${path}`, { ...init, headers })
}

async function invoke(
  path: string,
  init: RequestInit = {},
  env?: Partial<WaitlistEnv>,
  ip?: string,
  origin?: string,
) {
  const resolved: WaitlistEnv = {
    ASSETS: assets(),
    WAITLIST_DB: env && 'WAITLIST_DB' in env ? env.WAITLIST_DB : db,
    WAITLIST_COOKIE_SECRET: env && 'WAITLIST_COOKIE_SECRET' in env ? env.WAITLIST_COOKIE_SECRET : TEST_SECRET,
    WAITLIST_ALLOW_MEMORY: env?.WAITLIST_ALLOW_MEMORY,
  }
  return worker.fetch(request(path, init, ip, origin), resolved)
}

function cookieFrom(response: Response) {
  const header = response.headers.get('Set-Cookie') || ''
  return header.split(';')[0]
}

let db: ReturnType<typeof createMemoryWaitlistDb>

describe('waitlist API and cookie gating', () => {
  beforeEach(() => {
    resetRateLimitForTests()
    resetWaitlistForTests()
    db = createMemoryWaitlistDb()
  })

  afterEach(() => {
    resetWaitlistForTests()
  })

  it('creates a normalized signup, sets the unlock cookie, and returns 200', async () => {
    const response = await invoke('/api/waitlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: '  Driver@Example.COM ' }),
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('application/json; charset=utf-8')
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(response.headers.get('Content-Security-Policy')).toContain("default-src 'self'")
    const payload = await response.json()
    expect(payload).toMatchObject({ ok: true, unlocked: true, alreadyJoined: false, favoriteStop: null })
    expect(payload.referralCode).toMatch(/^[A-Za-z0-9]{8}$/)
    expect(db.rows).toHaveLength(1)
    expect(db.rows[0].email).toBe('driver@example.com')
    expect(db.rows[0].marketing_opt_in).toBe(1)

    const cookie = response.headers.get('Set-Cookie') || ''
    expect(cookie).toContain('haloway_beta_access=s1.m.')
    expect(cookie).toContain('HttpOnly')
    expect(cookie).toContain('SameSite=Lax')
    expect(cookie).toContain('Path=/')
    expect(cookie).toContain('Max-Age=2592000')
    expect(cookie).toContain('Secure')
    expect(cookie).not.toContain('u1.')
  })

  it('fails closed with 503 when WAITLIST_COOKIE_SECRET is missing and rejects unsigned cookies', async () => {
    const missing = await invoke(
      '/api/waitlist',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'secret@example.com' }),
      },
      { WAITLIST_COOKIE_SECRET: undefined },
    )
    expect(missing.status).toBe(503)
    expect(await missing.json()).toEqual({ error: 'Waitlist unavailable' })

    const status = await invoke('/api/waitlist/status', {}, { WAITLIST_COOKIE_SECRET: '' })
    expect(status.status).toBe(503)

    const unsigned = await invoke('/', { headers: { Cookie: 'haloway_beta_access=u1.ABCD1234.1700000000' } })
    expect(unsigned.status).toBe(302)
    expect(unsigned.headers.get('Location')).toBe('/waitlist')
  })

  it('fails closed with 503 when WAITLIST_DB is missing in production', async () => {
    const missing = await invoke('/api/waitlist/status', {}, { WAITLIST_DB: undefined })
    expect(missing.status).toBe(503)
    expect(await missing.json()).toEqual({ error: 'Waitlist unavailable' })
  })

  it('allows the in-memory store only with the explicit local/test flag', async () => {
    const local = await invoke(
      '/api/waitlist',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'memory@example.com' }),
      },
      { WAITLIST_DB: undefined, WAITLIST_ALLOW_MEMORY: true },
    )
    expect(local.status).toBe(200)
    expect((await local.json()).referralCode).toMatch(/^[A-Za-z0-9]{8}$/)
  })

  it('does not leak member data on an unverified duplicate email and issues a demo-only cookie', async () => {
    const first = await invoke('/api/waitlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'repeat@example.com' }),
    })
    const created = await first.json()
    expect(created.referralCode).toBeTruthy()

    const second = await invoke('/api/waitlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'REPEAT@example.com' }),
    })
    expect(second.status).toBe(200)
    const duplicate = await second.json()
    expect(duplicate).toEqual({ ok: true, unlocked: true })
    expect(duplicate).not.toHaveProperty('alreadyJoined')
    expect(duplicate).not.toHaveProperty('referralCode')
    expect(duplicate).not.toHaveProperty('favoriteStop')
    expect(db.rows).toHaveLength(1)

    const demoCookie = cookieFrom(second)
    expect(demoCookie).toContain('haloway_beta_access=s1.d.demo.')
    expect(demoCookie).not.toContain(created.referralCode)

    const unlocked = await invoke('/', { headers: { Cookie: demoCookie } })
    expect(unlocked.status).toBe(200)

    const status = await invoke('/api/waitlist/status', { headers: { Cookie: demoCookie } })
    expect(await status.json()).toEqual({ unlocked: true })

    const preference = await invoke('/api/waitlist/preference', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: demoCookie },
      body: JSON.stringify({ favoriteStop: 'gas' }),
    })
    expect(preference.status).toBe(403)
    expect(db.rows[0].favorite_stop).toBeNull()
  })

  it('re-unlocks a duplicate email when the matching member cookie is present', async () => {
    const first = await invoke('/api/waitlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'member@example.com' }),
    })
    const created = await first.json()
    const cookie = cookieFrom(first)

    const second = await invoke('/api/waitlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ email: 'MEMBER@example.com' }),
    })
    expect(second.status).toBe(200)
    expect(await second.json()).toEqual({
      ok: true,
      unlocked: true,
      alreadyJoined: true,
      referralCode: created.referralCode,
      favoriteStop: null,
    })
    expect(db.rows).toHaveLength(1)
    expect(cookieFrom(second)).toContain('haloway_beta_access=s1.m.')
  })

  it('rejects invalid email, non-POST methods, invalid JSON, and oversized bodies', async () => {
    const invalid = await invoke('/api/waitlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'not-an-email' }),
    })
    expect(invalid.status).toBe(400)

    const method = await invoke('/api/waitlist', { method: 'GET' })
    expect(method.status).toBe(405)

    const badJson = await invoke('/api/waitlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{nope',
    })
    expect(badJson.status).toBe(400)

    const oversized = await invoke('/api/waitlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ok@example.com', pad: 'x'.repeat(WAITLIST_LIMITS.bodyBytes) }),
    })
    expect(oversized.status).toBe(413)
  })

  it('rate-limits waitlist POST and GET status in separate buckets', async () => {
    const ip = '198.51.100.20'
    let lastStatus = new Response()
    for (let i = 0; i < WAITLIST_LIMITS.rateLimit + 1; i += 1) {
      lastStatus = await invoke('/api/waitlist/status', {}, undefined, ip)
    }
    expect(lastStatus.status).toBe(429)
    expect(lastStatus.headers.get('Retry-After')).toBeTruthy()
    expect(await lastStatus.json()).toEqual({ error: 'Too many requests' })

    const post = await invoke(
      '/api/waitlist',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'bucket@example.com' }),
      },
      undefined,
      ip,
    )
    expect(post.status).toBe(200)
  })

  it('stores a valid ?ref= code and ignores invalid or self-referrals', async () => {
    const referrer = await invoke('/api/waitlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'host@example.com' }),
    })
    const host = await referrer.json()

    const invited = await invoke(`/api/waitlist?ref=${host.referralCode}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'guest@example.com' }),
    })
    expect(invited.status).toBe(200)
    expect(db.rows.find((row) => row.email === 'guest@example.com')?.referred_by).toBe(host.referralCode)

    const invalid = await invoke('/api/waitlist?ref=missing1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'solo@example.com', ref: 'nope' }),
    })
    expect(invalid.status).toBe(200)
    expect(db.rows.find((row) => row.email === 'solo@example.com')?.referred_by).toBeNull()
  })

  it('updates favoriteStop for an unlocked member cookie and rejects missing cookies', async () => {
    const signup = await invoke('/api/waitlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'prefs@example.com' }),
    })
    const cookie = cookieFrom(signup)

    const unauthorized = await invoke('/api/waitlist/preference', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ favoriteStop: 'coffee' }),
    })
    expect(unauthorized.status).toBe(401)

    const saved = await invoke('/api/waitlist/preference', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ favoriteStop: 'ev' }),
    })
    expect(saved.status).toBe(200)
    expect(await saved.json()).toMatchObject({ ok: true, favoriteStop: 'ev' })

    const status = await invoke('/api/waitlist/status', { headers: { Cookie: cookie } })
    expect(status.headers.get('Cache-Control')).toBe('no-store')
    expect(await status.json()).toMatchObject({ unlocked: true, favoriteStop: 'ev' })
  })

  it('gates every SPA fallback path and leaves waitlist, privacy, and static assets public', async () => {
    const locked = await invoke('/?ref=Invite99')
    expect(locked.status).toBe(302)
    expect(locked.headers.get('Location')).toBe('/waitlist?ref=Invite99')

    expect((await invoke('/demo')).status).toBe(302)
    expect((await invoke('/index.html')).headers.get('Location')).toBe('/waitlist')
    expect((await invoke('/foo')).status).toBe(302)
    expect((await invoke('/foo')).headers.get('Location')).toBe('/waitlist')

    const waitlist = await invoke('/waitlist')
    expect(waitlist.status).toBe(200)
    expect(await waitlist.text()).toContain('Haloway app')
    expect(waitlist.headers.get('Content-Security-Policy')).toContain("script-src 'self'")

    expect((await invoke('/privacy')).status).toBe(200)
    expect((await invoke('/haloway-lockup-dark.png')).status).toBe(200)
    expect((await invoke('/manifest.webmanifest')).status).toBe(200)

    const signup = await invoke('/api/waitlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'unlock@example.com' }),
    })
    const cookie = cookieFrom(signup)
    const unlocked = await invoke('/', { headers: { Cookie: cookie } })
    expect(unlocked.status).toBe(200)
    expect(await unlocked.text()).toContain('Haloway app')
    expect((await invoke('/demo', { headers: { Cookie: cookie } })).status).toBe(200)
    expect((await invoke('/index.html', { headers: { Cookie: cookie } })).status).toBe(200)
    expect((await invoke('/foo', { headers: { Cookie: cookie } })).status).toBe(200)
  })

  it('omits Secure only for local http hosts and forces it otherwise', async () => {
    const local = await invoke(
      '/api/waitlist',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'local@example.com' }),
      },
      undefined,
      undefined,
      'http://127.0.0.1:4173',
    )
    expect(local.headers.get('Set-Cookie')).not.toContain('Secure')

    const productionHttp = await invoke(
      '/api/waitlist',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'prodhttp@example.com' }),
      },
      undefined,
      undefined,
      'http://haloway.test',
    )
    expect(productionHttp.headers.get('Set-Cookie')).toContain('Secure')
  })

  it('rejects tampered signed cookies', async () => {
    const signup = await invoke('/api/waitlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'signed@example.com' }),
    })
    const cookie = cookieFrom(signup).replace(/.$/, 'x')
    const locked = await invoke('/', { headers: { Cookie: cookie } })
    expect(locked.status).toBe(302)
  })
})
