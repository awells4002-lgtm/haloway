# Haloway

**Fast navigation with effortless stops strictly ≤ 1.0 mile off your active route.** No 15-minute detours.

Haloway is a mobile-first turn-by-turn navigation web app. Plan a multi-stop drive, follow live GPS, and add gas, coffee, food, groceries, or EV charging that stay inside a tight geodesic corridor around the remaining route.

## Live Demo

Join the waitlist at **[https://haloway-d6u.pages.dev/waitlist](https://haloway-d6u.pages.dev/waitlist)** to unlock the Phase 1 web demo. Direct `/` links redirect to the waitlist until the `haloway_beta_access` cookie is set.

## Key Features

### Multi-location Route Setup

Build a planned drive as `Origin → Location 1 → Location 2 → … → Final Destination`.

- **`+ Add location`** inserts another stop with full place autocomplete
- Reorder and remove controls keep the planned sequence under your control
- Numbered pins mark intermediate locations on the map
- Total ETA and distance update for the full multi-leg route
- Empty in-progress rows leave the current preview unchanged

### Real-time live GPS tracking

Once you start navigation, Haloway follows the device with `watchPosition`:

- Heading puck that rotates with travel direction
- Auto-follow camera with a **Recenter** control
- Dynamic passed / remaining route split as you progress
- Debounced live off-route rerouting when you leave the line
- Graceful fallback when location permission is denied or unavailable

### Strict ≤ 1.0 mile Add Stop corridor

**Add Stop** keeps every candidate inside a **≤ 1.0 mile** geodesic corridor of the selected route segment. The radius never expands.

- Segmented toggle: **`Next 0.5–5 mi`** (default, fast) | **`Full route`**
- Quick categories: **Gas**, **Coffee**, **Food**, **Groceries**, **EV**
- Each result shows added detour time (`+X min`) and off-route distance (`0.X mi off route`)
- Least-detour leg auto-insertion preserves planned locations and their order
- Strict empty states, including `Less than 0.5 mi left on your route` in ahead mode with a one-tap switch to Full route

Ahead mode searches the upcoming **0.5–5.0 mile** window of the remaining multi-leg route (clamped to the destination when fewer than 5.0 miles remain). Full route searches the entire remaining route. Both modes keep a place only when Turf `pointToLineDistance` to the selected segment is **≤ 1.0 mile**. Results rank by lowest added driving time.

### Responsive Haloway interface

- Mobile: 3-detent glass sheet (`peek` / `half` / `full`)
- Desktop: floating sidebar
- Original sunset palette (violet, magenta, coral, and gold)
- Concept B Sunset Halo web / PWA icons in `public/`

## Tech Stack & Architecture

| Layer | Choice |
| --- | --- |
| UI | React, TypeScript, Vite, Tailwind CSS |
| Map | MapLibre GL JS |
| Corridor math | Turf.js geodesic distance and line slicing |
| Routing | OSRM |
| Geocoding | Photon, with Nominatim fallback |
| POIs | Overpass |
| Hosting | Cloudflare Pages |

The browser talks only to same-origin `/api/*` routes. Locally, Vite’s dev and preview servers proxy those paths. In production, `public/_worker.js` is copied by `vite build` to `dist/_worker.js`, and Cloudflare Pages uses that worker to proxy:

- `/api/osrm`
- `/api/photon`
- `/api/nominatim`
- `/api/overpass`
- `/api/approx-location`
- `/api/waitlist`
- `/api/waitlist/preference`
- `/api/waitlist/status`

Routing, geocoding, and POI lookup sit behind swappable interfaces in `src/providers/types.ts`:

- `RoutingProvider`
- `GeocodingProvider`
- `PoiProvider`

Replace the default OSRM / Photon / Overpass classes without changing UI or corridor rules.

### Project layout

```text
src/
  geo/          corridor, detour insertion, tracking, planned locations
  hooks/        live location, appearance, desktop breakpoint
  map/          MapLibre canvas, layers, basemap styles
  providers/    RoutingProvider / GeocodingProvider / PoiProvider
  ui/           glass sheet, category icons, formatters
public/         Concept B Sunset Halo icons, PWA manifest, _worker.js, _headers
```

## Local Development

Requires Node.js 20+ and npm.

```bash
npm install
npm run dev
```

The dev server starts at `http://localhost:5173` and proxies OSRM, Photon, Nominatim, and Overpass so the browser does not need API keys.

```bash
npm test
npm run build
npm run preview
```

- `npm test` runs the Vitest corridor, planned-route, and tracking suites
- `npm run build` typechecks with `tsc -b` and writes a production bundle to `dist/`, including `dist/_worker.js`
- `npm run preview` serves the production build with the same local `/api/*` proxy

### Deploy to Cloudflare Pages

1. Run `npm run build`.
2. Deploy the `dist/` directory to Cloudflare Pages.
3. Confirm `dist/_worker.js` and `dist/_headers` are present so Pages advanced mode can serve `/api/*` with security headers.

The live Phase 1 deployment is [https://haloway-d6u.pages.dev](https://haloway-d6u.pages.dev).

### Waitlist D1 binding

The Web Beta is gated behind `/waitlist`. Production waitlist storage uses Cloudflare D1:

| Binding / secret | Required | Purpose |
| --- | --- | --- |
| `WAITLIST_DB` | Yes | D1 database binding for `waitlist_signups` |
| `WAITLIST_COOKIE_SECRET` | Yes | HMAC-SHA256 secret for the `haloway_beta_access` cookie |

1. Create the database: `npx wrangler d1 create haloway-waitlist`
2. Apply `migrations/0001_waitlist.sql`
3. In the Pages project, add a D1 binding named **`WAITLIST_DB`**
4. Set **`WAITLIST_COOKIE_SECRET`** (Pages → Settings → Variables and Secrets)
5. Redeploy `dist/` so `_worker.js` can read the binding

Production fails closed with `503` if `WAITLIST_DB` or `WAITLIST_COOKIE_SECRET` is missing. Local `npm run dev` and `npm run preview` use an in-memory waitlist store and a local cookie secret, so the signup flow works without D1.

## Roadmap

1. **Phase 1 — Web App (live testing).** Current React / MapLibre client on Cloudflare Pages, used to validate corridor search, live GPS, and multi-location routing.
2. **Phase 2 — Native iOS.** SwiftUI + MapKit client with background navigation, then TestFlight and App Store distribution. Provider interfaces stay swappable so the same corridor rules can move with the native client.

## Attribution & Data Notice

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright).

Routing, geocoding, and place search use [OSRM](https://project-osrm.org/), [Photon](https://photon.komoot.io/), Nominatim, and [Overpass](https://wiki.openstreetmap.org/wiki/Overpass_API). Public demo instances of these services are for **Phase 1 prototyping only** and are not a production SLA.

Basemap tiles are served by OpenFreeMap, with CARTO Voyager / Dark Matter styles as fallback.

## Icons

Concept B · Sunset Halo assets live in `public/` and are wired in `index.html` and `manifest.webmanifest`:

- `favicon.svg`
- `favicon-32x32.png`
- `apple-touch-icon.png`
- `icon-192.png`
- `icon-512.png`
- `icon-512-maskable.png`
