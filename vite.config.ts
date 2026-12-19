/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import type { IncomingMessage, ServerResponse } from 'node:http'
import pagesWorker, {
  API_LIMITS,
  createMemoryWaitlistDb,
  verifyBetaAccessCookie,
  WAITLIST_LIMITS,
} from './public/_worker.js'

const localWaitlistDb = createMemoryWaitlistDb()

function localEnv() {
  return {
    ASSETS: { fetch: async () => new Response('Not found', { status: 404 }) },
    WAITLIST_DB: localWaitlistDb,
    WAITLIST_COOKIE_SECRET: process.env.WAITLIST_COOKIE_SECRET,
  }
}

function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer | 'too-large'> {
  return new Promise((resolve, reject) => {
    const declared = req.headers['content-length']
    if (declared != null && declared !== '') {
      const length = Number(declared)
      if (Number.isFinite(length) && length > maxBytes) {
        resolve('too-large')
        req.resume()
        return
      }
    }

    const chunks: Buffer[] = []
    let total = 0
    let settled = false

    const finish = (value: Buffer | 'too-large') => {
      if (settled) return
      settled = true
      resolve(value)
    }

    req.on('data', (chunk) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      total += buffer.length
      if (total > maxBytes) {
        req.destroy()
        finish('too-large')
        return
      }
      chunks.push(buffer)
    })
    req.on('end', () => finish(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function sendWorkerResponse(res: ServerResponse, response: Response) {
  res.statusCode = response.status
  response.headers.forEach((value, key) => {
    res.setHeader(key, value)
  })
  void response.arrayBuffer().then((buffer) => {
    res.end(Buffer.from(buffer))
  })
}

function requestFromNode(req: IncomingMessage, url: string, body?: Buffer) {
  const method = req.method || 'GET'
  const headers = new Headers()
  for (const [key, value] of Object.entries(req.headers)) {
    if (value == null) continue
    headers.set(key, Array.isArray(value) ? value.join(', ') : String(value))
  }
  if (!headers.get('CF-Connecting-IP')) {
    headers.set('CF-Connecting-IP', req.socket.remoteAddress || '127.0.0.1')
  }
  return new Request(`http://127.0.0.1${url}`, {
    method,
    headers,
    body: body && body.length > 0 ? body : undefined,
  })
}

function mapsApiProxy(): Plugin {
  const attach = (middlewares: { use: (fn: (req: IncomingMessage, res: ServerResponse, next: () => void) => void) => void }) => {
    middlewares.use((req, res, next) => {
      const url = req.url ?? ''
      const path = url.split('?')[0] || '/'

      if (path === '/' || path === '/demo' || path === '/demo/') {
        void (async () => {
          try {
            const request = requestFromNode(req, url)
            const session = await verifyBetaAccessCookie(request, localEnv())
            if (!session) {
              const incoming = new URL(url, 'http://127.0.0.1')
              const target = new URL('/waitlist', 'http://127.0.0.1')
              const ref = incoming.searchParams.get('ref')
              if (ref) target.searchParams.set('ref', ref)
              res.statusCode = 302
              res.setHeader('Location', `${target.pathname}${target.search}`)
              res.setHeader('Cache-Control', 'no-store')
              res.end()
              return
            }
            next()
          } catch {
            next()
          }
        })()
        return
      }

      if (!url.startsWith('/api/')) {
        next()
        return
      }

      void (async () => {
        try {
          const method = req.method || 'GET'
          const maxBytes = url.startsWith('/api/waitlist')
            ? url.startsWith('/api/waitlist/preference')
              ? WAITLIST_LIMITS.preferenceBodyBytes
              : WAITLIST_LIMITS.bodyBytes
            : API_LIMITS.overpassBodyBytes

          let body: Buffer | undefined
          if (method !== 'GET' && method !== 'HEAD') {
            const read = await readBody(req, maxBytes)
            if (read === 'too-large') {
              res.statusCode = 413
              res.setHeader('Content-Type', 'application/json; charset=utf-8')
              res.setHeader('X-Content-Type-Options', 'nosniff')
              res.setHeader('Cache-Control', 'no-store')
              res.end(JSON.stringify({ error: 'Request body too large' }))
              return
            }
            body = read
          }

          const request = requestFromNode(req, url, body)
          const response = await pagesWorker.fetch(request, localEnv())
          sendWorkerResponse(res, response)
        } catch {
          res.statusCode = 502
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.end(JSON.stringify({ error: 'Upstream request failed' }))
        }
      })()
    })
  }

  return {
    name: 'maps-api-proxy',
    configureServer(server) {
      attach(server.middlewares)
    },
    configurePreviewServer(server) {
      attach(server.middlewares)
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), mapsApiProxy()],
  server: {
    port: 5173,
  },
  preview: {
    port: 4173,
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
})
