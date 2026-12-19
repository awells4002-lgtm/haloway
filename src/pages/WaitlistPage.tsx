import { useEffect, useMemo, useState, type FormEvent } from 'react'

type FavoriteStop = 'coffee' | 'food' | 'gas' | 'ev'

type WaitlistStatus = {
  unlocked: boolean
  referralCode?: string
  favoriteStop?: FavoriteStop | null
}

type SignupResponse = {
  ok: true
  unlocked?: boolean
  alreadyJoined?: boolean
  referralCode?: string
  favoriteStop?: FavoriteStop | null
}

const STOP_CHIPS: Array<{ id: FavoriteStop; label: string }> = [
  { id: 'coffee', label: 'Coffee' },
  { id: 'food', label: 'Food' },
  { id: 'gas', label: 'Gas' },
  { id: 'ev', label: 'EV' },
]

function currentRef() {
  return new URLSearchParams(window.location.search).get('ref') || ''
}

export function WaitlistPage() {
  const [email, setEmail] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [alreadyJoined, setAlreadyJoined] = useState(false)
  const [unlocked, setUnlocked] = useState(false)
  const [referralCode, setReferralCode] = useState<string | null>(null)
  const [favoriteStop, setFavoriteStop] = useState<FavoriteStop | null>(null)
  const [copied, setCopied] = useState(false)
  const memberSession = Boolean(referralCode)

  const inviteUrl = useMemo(() => {
    if (!referralCode) return ''
    const url = new URL('/waitlist', window.location.origin)
    url.searchParams.set('ref', referralCode)
    return url.toString()
  }, [referralCode])

  useEffect(() => {
    document.documentElement.classList.add('waitlist-mode')
    return () => document.documentElement.classList.remove('waitlist-mode')
  }, [])

  useEffect(() => {
    void fetch('/api/waitlist/status', { credentials: 'same-origin' })
      .then(async (response) => {
        if (!response.ok) return
        const payload = (await response.json()) as WaitlistStatus
        if (!payload.unlocked) return
        setUnlocked(true)
        if (!payload.referralCode) return
        setReferralCode(payload.referralCode)
        setFavoriteStop(payload.favoriteStop ?? null)
        setAlreadyJoined(true)
      })
      .catch(() => undefined)
  }, [])

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault()
    setSubmitting(true)
    setError(null)
    try {
      const ref = currentRef()
      const response = await fetch('/api/waitlist', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(ref ? { email, ref } : { email }),
      })
      const payload = (await response.json()) as SignupResponse & { error?: string }
      if (!response.ok || !payload.ok) {
        setError(payload.error || 'Unable to join the waitlist right now.')
        return
      }
      setUnlocked(true)
      setAlreadyJoined(Boolean(payload.alreadyJoined))
      setReferralCode(payload.referralCode ?? null)
      setFavoriteStop(payload.favoriteStop ?? null)
    } catch {
      setError('Unable to join the waitlist right now.')
    } finally {
      setSubmitting(false)
    }
  }

  const savePreference = async (stop: FavoriteStop) => {
    setFavoriteStop(stop)
    try {
      await fetch('/api/waitlist/preference', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ favoriteStop: stop }),
      })
    } catch {
      /* keep the optimistic selection */
    }
  }

  const shareInvite = async () => {
    if (!inviteUrl) return
    try {
      if (navigator.share) {
        await navigator.share({ title: 'Haloway', url: inviteUrl })
        return
      }
    } catch {
      /* fall through to copy */
    }
    try {
      await navigator.clipboard.writeText(inviteUrl)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      setCopied(false)
    }
  }

  return (
    <div className="waitlist-page">
      <div className="waitlist-glow" aria-hidden />
      <section className="waitlist-hero">
        <img
          className="waitlist-lockup"
          src="/haloway-lockup-dark.png"
          alt="Haloway"
          width="220"
          height="59"
        />
        <p className="waitlist-eyebrow">iOS Beta · Instant Web Demo</p>
        {!unlocked ? (
          <>
            <h1 className="waitlist-headline">Fastest routes. Stops strictly within 1 mile.</h1>
            <p className="waitlist-subcopy">Join the waitlist to unlock the live Haloway web demo right now.</p>
            <form className="waitlist-card" onSubmit={(event) => void onSubmit(event)}>
              <label className="waitlist-label" htmlFor="waitlist-email">
                Email
              </label>
              <input
                id="waitlist-email"
                className="waitlist-input"
                data-testid="waitlist-email"
                type="email"
                inputMode="email"
                autoComplete="email"
                placeholder="you@email.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
              />
              <button className="waitlist-cta" data-testid="waitlist-submit" type="submit" disabled={submitting}>
                {submitting ? 'Unlocking…' : 'Join & Unlock Demo'}
              </button>
              <p className="waitlist-optin">
                By joining to unlock the Web Beta, you agree to receive Haloway waitlist updates and marketing emails,
                and accept our <a href="/privacy">Privacy Policy</a>. Unsubscribe anytime.
              </p>
              {error && (
                <p className="waitlist-error" data-testid="waitlist-error">
                  {error}
                </p>
              )}
            </form>
          </>
        ) : (
          <div className="waitlist-card waitlist-unlocked" data-testid="waitlist-unlocked">
            <div className="waitlist-badge" aria-hidden>
              ✦
            </div>
            <h1 className="waitlist-unlocked-title">
              {alreadyJoined ? "You're on the list — web demo unlocked!" : "You're in — web demo unlocked!"}
            </h1>
            <a className="waitlist-cta" data-testid="open-demo" href="/">
              Open Live Web Demo →
            </a>
            <p className="waitlist-safety">
              Web Beta is for testing and preview only—always follow posted traffic laws and signs; location and route
              data may not be accurate.
            </p>
            {memberSession && (
              <>
                <p className="waitlist-stop-label">Go-to route stop?</p>
                <div className="waitlist-chips" role="group" aria-label="Go-to route stop">
                  {STOP_CHIPS.map((chip) => (
                    <button
                      key={chip.id}
                      type="button"
                      className={`waitlist-chip ${favoriteStop === chip.id ? 'selected' : ''}`}
                      data-testid={`stop-${chip.id}`}
                      aria-pressed={favoriteStop === chip.id}
                      onClick={() => void savePreference(chip.id)}
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>
                <div className="waitlist-referral">
                  <p className="waitlist-stop-label">Move up the waitlist</p>
                  <div className="waitlist-referral-row">
                    <code data-testid="referral-link">{inviteUrl}</code>
                    <button type="button" className="waitlist-copy" data-testid="copy-referral" onClick={() => void shareInvite()}>
                      Share / Copy
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </section>

      <section className="waitlist-proof">
        <span>Fastest Routes</span>
        <span>Strict 1-Mile Corridor</span>
        <span>Zero 15-Min Detours</span>
      </section>

      <footer className="waitlist-footer">
        Haloway is in early beta; iOS release is subject to App Store review. Not affiliated with Apple Inc. ·{' '}
        <a href="/privacy">Privacy Policy</a>
      </footer>

      {copied && (
        <div className="waitlist-toast" data-testid="copied-toast">
          Copied!
        </div>
      )}
    </div>
  )
}
