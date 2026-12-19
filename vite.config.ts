/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import type { IncomingMessage, ServerResponse } from 'node:http'

const USER_AGENT = 'HalowayPhase1/0.1 (navigation testing)'

const OVERPASS_UPSTREAMS = [
  { url: 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', timeoutMs: 20000 },
  { url: 'https://overpass-api.de/api/interpreter', timeoutMs: 4000 },
  { url: 'https://overpass.kumi.systems/api/interpreter', timeoutMs: 4000 },
  { url: 'https://overpass.private.coffee/api/interpreter', timeoutMs: 4000 },
]

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function sendJson(res: ServerResponse, payload: unknown, status = 200) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(payload))
}

function fallbackFor(url: string): unknown {
  if (url.startsWith('/api/photon/')) return { type: 'FeatureCollection', features: [] }
  if (url.startsWith('/api/nominatim/reverse')) {
    return { place_id: 0, display_name: 'Current location', lat: '0', lon: '0' }
  }
  if (url.startsWith('/api/nominatim/')) return []
  if (url.startsWith('/api/osrm/')) return { code: 'NoRoute', routes: [], message: 'Routing unavailable' }
  return {}
}

async function proxyTo(
  req: IncomingMessage,
  res: ServerResponse,
  target: string,
  requestUrl: string,
  extraHeaders: Record<string, string> = {},
) {
  const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await readBody(req)
  const headers: Record<string, string> = {
    'User-Agent': USER_AGENT,
    Accept: req.headers.accept || '*/*',
    ...extraHeaders,
  }
  if (req.headers['content-type']) {
    headers['Content-Type'] = String(req.headers['content-type'])
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const upstream = await fetch(target, {
        method: req.method,
        headers,
        body,
        signal: AbortSignal.timeout(12000),
      })
      const buffer = Buffer.from(await upstream.arrayBuffer())
      if (!upstream.ok) {
        if (attempt < 2) continue
        sendJson(res, fallbackFor(requestUrl))
        return
      }
      res.statusCode = 200
      const contentType = upstream.headers.get('content-type')
      if (contentType) res.setHeader('Content-Type', contentType)
      res.end(buffer)
      return
    } catch {
      if (attempt < 2) continue
      sendJson(res, fallbackFor(requestUrl))
      return
    }
  }
}

async function proxyOverpass(req: IncomingMessage, res: ServerResponse) {
  const body = await readBody(req)

  for (const target of OVERPASS_UPSTREAMS) {
    try {
      const upstream = await fetch(target.url, {
        method: 'POST',
        headers: {
          'User-Agent': USER_AGENT,
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          Accept: 'application/json',
        },
        body,
        signal: AbortSignal.timeout(target.timeoutMs),
      })
      const buffer = Buffer.from(await upstream.arrayBuffer())
      const looksJson = buffer.length > 0 && buffer[0] === 0x7b
      if (!upstream.ok || !looksJson) continue
      const payload = JSON.parse(buffer.toString('utf8')) as {
        elements?: unknown[]
        osm3s?: { timestamp_osm_base?: string }
      }
      if (!Array.isArray(payload.elements)) continue
      const timestamp = payload.osm3s?.timestamp_osm_base ?? ''
      const fresh = timestamp >= '2020'
      if (payload.elements.length === 0 && !fresh) continue
      res.statusCode = 200
      res.setHeader('Content-Type', 'application/json')
      res.end(buffer)
      return
    } catch {
      // Try the next Overpass mirror.
    }
  }

  sendJson(res, { elements: [] })
}

function mapsApiProxy(): Plugin {
  const attach = (middlewares: { use: (fn: (req: IncomingMessage, res: ServerResponse, next: () => void) => void) => void }) => {
    middlewares.use((req, res, next) => {
      const url = req.url ?? ''
      void (async () => {
        try {
          if (url.startsWith('/api/osrm/')) {
            await proxyTo(
              req,
              res,
              `https://router.project-osrm.org/${url.slice('/api/osrm/'.length)}`,
              url,
            )
            return
          }
          if (url.startsWith('/api/photon/')) {
            await proxyTo(req, res, `https://photon.komoot.io/${url.slice('/api/photon/'.length)}`, url)
            return
          }
          if (url.startsWith('/api/nominatim/')) {
            await proxyTo(
              req,
              res,
              `https://nominatim.openstreetmap.org/${url.slice('/api/nominatim/'.length)}`,
              url,
            )
            return
          }
          if (url.startsWith('/api/overpass')) {
            await proxyOverpass(req, res)
            return
          }
          next()
        } catch {
          sendJson(res, fallbackFor(url))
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
    host: true,
    port: 5173,
  },
  preview: {
    host: true,
    port: 4173,
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
})
