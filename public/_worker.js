// Haloway Pages advanced-mode worker: proxies /api/* to upstream OSM services, serves static assets otherwise.

const UA = "Haloway/1.0 (https://haloway-d6u.pages.dev)";
const PHOTON_HOSTS = ["https://photon.komoot.io", "https://photon.lonvia.de"];
export const OVERPASS_HOSTS = [
  "https://lz4.overpass-api.de",
  "https://overpass-api.de",
  "https://overpass.private.coffee",
  "https://overpass.kumi.systems",
];

export const API_LIMITS = {
  maxQueryLength: 1024,
  maxQueryParams: 12,
  maxWaypoints: 25,
  minWaypoints: 2,
  maxPhotonLimit: 15,
  maxNominatimLimit: 20,
  maxSearchQueryLength: 200,
  overpassBodyBytes: 8192,
  overpassTimeoutMax: 15,
  overpassOutLimitMax: 50,
  overpassBboxMaxSpan: 1.5,
  cacheTtlSeconds: 45,
  rateWindowMs: 60_000,
  rateLimitGet: 180,
  rateLimitPost: 40,
};

const MAP_CONNECT_HOSTS = [
  "https://tiles.openfreemap.org",
  "https://basemaps.cartocdn.com",
  "https://tiles.basemaps.cartocdn.com",
];

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  "style-src 'self'",
  `connect-src 'self' data: blob: ${MAP_CONNECT_HOSTS.join(" ")}`,
  `img-src 'self' data: blob: ${MAP_CONNECT_HOSTS.join(" ")}`,
  `font-src 'self' data: blob: ${MAP_CONNECT_HOSTS.join(" ")}`,
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "object-src 'none'",
].join("; ");

const SECURITY_HEADERS = {
  "Content-Security-Policy": CONTENT_SECURITY_POLICY,
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "geolocation=(self), camera=(), microphone=()",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
};

const OSRM_PARAMS = new Set(["overview", "geometries", "steps", "alternatives", "annotations", "continue_straight"]);
const PHOTON_SEARCH_PARAMS = new Set(["q", "lat", "lon", "limit", "lang"]);
const PHOTON_REVERSE_PARAMS = new Set(["lat", "lon", "limit", "lang"]);
const NOMINATIM_SEARCH_PARAMS = new Set([
  "q",
  "format",
  "limit",
  "addressdetails",
  "bounded",
  "viewbox",
  "accept-language",
]);
const NOMINATIM_REVERSE_PARAMS = new Set(["lat", "lon", "format", "addressdetails", "zoom"]);

const OVERPASS_EXACT_FILTERS = new Set([
  'nwr["amenity"="fuel"]',
  'nwr["amenity"="cafe"]',
  'nwr["amenity"="restaurant"]',
  'nwr["amenity"="fast_food"]',
  'nwr["shop"="supermarket"]',
  'nwr["shop"="convenience"]',
  'nwr["shop"="grocery"]',
  'nwr["amenity"="charging_station"]',
]);

const rateBuckets = new Map();
const waitlistPostRateBuckets = new Map();
const waitlistStatusRateBuckets = new Map();

export const WAITLIST_LIMITS = {
  bodyBytes: 2048,
  preferenceBodyBytes: 512,
  emailMaxLength: 254,
  rateWindowMs: 10 * 60_000,
  rateLimit: 10,
  cookieName: "haloway_beta_access",
  cookieMaxAge: 2_592_000,
  referralCodeLength: 8,
};

export const FAVORITE_STOPS = ["coffee", "food", "gas", "ev"];

const REFERRAL_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
const memoryWaitlistDb = createMemoryWaitlistDb();

export function resetRateLimitForTests() {
  rateBuckets.clear();
  waitlistPostRateBuckets.clear();
  waitlistStatusRateBuckets.clear();
}

export function resetWaitlistForTests() {
  memoryWaitlistDb.reset();
  waitlistPostRateBuckets.clear();
  waitlistStatusRateBuckets.clear();
}

export function createMemoryWaitlistDb() {
  const rows = [];
  let nextId = 1;

  function clone(row) {
    return row ? { ...row } : null;
  }

  return {
    rows,
    reset() {
      rows.length = 0;
      nextId = 1;
    },
    prepare(sql) {
      const statement = String(sql).replace(/\s+/g, " ").trim();
      return {
        bind(...params) {
          return {
            async first() {
              if (statement.includes("FROM waitlist_signups WHERE email = ?")) {
                return clone(rows.find((row) => row.email === params[0]) || null);
              }
              if (statement.includes("FROM waitlist_signups WHERE referral_code = ?")) {
                return clone(rows.find((row) => row.referral_code === params[0]) || null);
              }
              return null;
            },
            async run() {
              if (statement.startsWith("INSERT INTO waitlist_signups")) {
                const [email, marketingOptIn, referralCode, referredBy, favoriteStop, createdAt, updatedAt] = params;
                if (rows.some((row) => row.email === email)) {
                  throw new Error("UNIQUE constraint failed: waitlist_signups.email");
                }
                if (rows.some((row) => row.referral_code === referralCode)) {
                  throw new Error("UNIQUE constraint failed: waitlist_signups.referral_code");
                }
                const row = {
                  id: nextId,
                  email,
                  marketing_opt_in: marketingOptIn,
                  referral_code: referralCode,
                  referred_by: referredBy,
                  favorite_stop: favoriteStop,
                  created_at: createdAt,
                  updated_at: updatedAt,
                };
                nextId += 1;
                rows.push(row);
                return { success: true, meta: { last_row_id: row.id, changes: 1 } };
              }
              if (statement.startsWith("UPDATE waitlist_signups SET favorite_stop")) {
                const [favoriteStop, updatedAt, referralCode] = params;
                const row = rows.find((entry) => entry.referral_code === referralCode);
                if (!row) return { success: true, meta: { changes: 0 } };
                row.favorite_stop = favoriteStop;
                row.updated_at = updatedAt;
                return { success: true, meta: { changes: 1 } };
              }
              return { success: true, meta: { changes: 0 } };
            },
            async all() {
              return { results: rows.map(clone) };
            },
          };
        },
      };
    },
  };
}

function applySecurityHeaders(headers) {
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) headers.set(key, value);
  return headers;
}

function jsonResponse(payload, status, extra) {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": status === 200 ? `public, max-age=${API_LIMITS.cacheTtlSeconds}` : "no-store",
  });
  applySecurityHeaders(headers);
  if (extra) for (const [key, value] of Object.entries(extra)) headers.set(key, value);
  const body = typeof payload === "string" ? payload : JSON.stringify(payload);
  return new Response(body, { status, headers });
}

function jsonError(status, error, extra) {
  return jsonResponse({ error }, status, extra);
}

function clientIp(request) {
  return (
    request.headers.get("CF-Connecting-IP") ||
    (request.headers.get("X-Forwarded-For") || "").split(",")[0].trim() ||
    "unknown"
  );
}

function checkRateLimit(ip, method) {
  const now = Date.now();
  const kind = method === "POST" ? "post" : "get";
  const limit = kind === "post" ? API_LIMITS.rateLimitPost : API_LIMITS.rateLimitGet;
  const key = `${ip}:${kind}`;
  let bucket = rateBuckets.get(key);
  if (!bucket || now - bucket.start >= API_LIMITS.rateWindowMs) {
    bucket = { start: now, count: 0 };
    rateBuckets.set(key, bucket);
  }
  bucket.count += 1;
  if (rateBuckets.size > 5000) {
    for (const [entryKey, entry] of rateBuckets) {
      if (now - entry.start >= API_LIMITS.rateWindowMs) rateBuckets.delete(entryKey);
    }
  }
  if (bucket.count > limit) {
    return Math.max(1, Math.ceil((bucket.start + API_LIMITS.rateWindowMs - now) / 1000));
  }
  return 0;
}

function parseFiniteNumber(value) {
  if (typeof value !== "string" || value.trim() === "") return null;
  if (!/^-?\d+(?:\.\d+)?$/.test(value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function validLat(value) {
  const number = parseFiniteNumber(value);
  return number != null && number >= -90 && number <= 90;
}

function validLon(value) {
  const number = parseFiniteNumber(value);
  return number != null && number >= -180 && number <= 180;
}

function validLimit(value, max) {
  if (value == null) return true;
  if (!/^\d+$/.test(value)) return false;
  const number = Number(value);
  return number >= 1 && number <= max;
}

function allowedParams(searchParams, allowed) {
  const keys = [...searchParams.keys()];
  if (keys.length > API_LIMITS.maxQueryParams) return false;
  for (const key of keys) {
    if (!allowed.has(key)) return false;
    if (searchParams.getAll(key).length > 1) return false;
  }
  return true;
}

function validateLatLonLimit(searchParams, { requireLatLon, maxLimit }) {
  const lat = searchParams.get("lat");
  const lon = searchParams.get("lon");
  if (requireLatLon) {
    if (!validLat(lat) || !validLon(lon)) return "lat and lon must be valid coordinates";
  } else {
    if (lat != null && !validLat(lat)) return "lat must be a valid coordinate";
    if (lon != null && !validLon(lon)) return "lon must be a valid coordinate";
    if ((lat == null) !== (lon == null)) return "lat and lon must be provided together";
  }
  if (!validLimit(searchParams.get("limit"), maxLimit)) return "limit is out of range";
  return null;
}

function validateOsrmPath(pathname) {
  const prefix = "/api/osrm/route/v1/driving/";
  if (!pathname.startsWith(prefix)) return "Unsupported routing path";
  const coords = pathname.slice(prefix.length);
  if (!coords || coords.includes("/") || coords.includes("..")) return "Invalid routing coordinates";
  const waypoints = coords.split(";");
  if (waypoints.length < API_LIMITS.minWaypoints || waypoints.length > API_LIMITS.maxWaypoints) {
    return "Waypoint count is out of range";
  }
  for (const waypoint of waypoints) {
    const parts = waypoint.split(",");
    if (parts.length !== 2 || !validLon(parts[0]) || !validLat(parts[1])) {
      return "Invalid coordinate format";
    }
  }
  return null;
}

function validateViewbox(value) {
  if (value == null) return true;
  const parts = value.split(",");
  if (parts.length !== 4) return false;
  return validLon(parts[0]) && validLat(parts[1]) && validLon(parts[2]) && validLat(parts[3]);
}

export function validateApiRequest(method, url) {
  const pathname = url.pathname;
  const search = url.search.startsWith("?") ? url.search.slice(1) : url.search;
  if (search.length > API_LIMITS.maxQueryLength) {
    return { status: 400, error: "Query string is too long" };
  }

  if (pathname === "/api/osrm" || pathname.startsWith("/api/osrm/")) {
    if (method !== "GET") return { status: 405, error: "Method not allowed", allow: "GET" };
    const pathError = validateOsrmPath(pathname);
    if (pathError) return { status: 400, error: pathError };
    if (!allowedParams(url.searchParams, OSRM_PARAMS)) return { status: 400, error: "Unsupported query parameter" };
    return { status: 200, route: "osrm" };
  }

  if (pathname === "/api/photon/api" || pathname === "/api/photon/api/" || pathname === "/api/photon/reverse") {
    if (method !== "GET") return { status: 405, error: "Method not allowed", allow: "GET" };
    const reverse = pathname === "/api/photon/reverse";
    const allowed = reverse ? PHOTON_REVERSE_PARAMS : PHOTON_SEARCH_PARAMS;
    if (!allowedParams(url.searchParams, allowed)) return { status: 400, error: "Unsupported query parameter" };
    const coordError = validateLatLonLimit(url.searchParams, {
      requireLatLon: reverse,
      maxLimit: API_LIMITS.maxPhotonLimit,
    });
    if (coordError) return { status: 400, error: coordError };
    if (!reverse) {
      const q = url.searchParams.get("q");
      if (!q || !q.trim()) return { status: 400, error: "q is required" };
      if (q.length > API_LIMITS.maxSearchQueryLength) return { status: 400, error: "q is too long" };
    }
    return { status: 200, route: "photon" };
  }

  if (pathname === "/api/nominatim/search" || pathname === "/api/nominatim/reverse") {
    if (method !== "GET") return { status: 405, error: "Method not allowed", allow: "GET" };
    const reverse = pathname === "/api/nominatim/reverse";
    const allowed = reverse ? NOMINATIM_REVERSE_PARAMS : NOMINATIM_SEARCH_PARAMS;
    if (!allowedParams(url.searchParams, allowed)) return { status: 400, error: "Unsupported query parameter" };
    const coordError = validateLatLonLimit(url.searchParams, {
      requireLatLon: reverse,
      maxLimit: API_LIMITS.maxNominatimLimit,
    });
    if (coordError) return { status: 400, error: coordError };
    if (!reverse) {
      const q = url.searchParams.get("q");
      if (!q || !q.trim()) return { status: 400, error: "q is required" };
      if (q.length > API_LIMITS.maxSearchQueryLength) return { status: 400, error: "q is too long" };
      if (!validateViewbox(url.searchParams.get("viewbox"))) return { status: 400, error: "viewbox is invalid" };
    }
    const format = url.searchParams.get("format");
    if (format && format !== "json" && format !== "geojson") return { status: 400, error: "format is invalid" };
    return { status: 200, route: "nominatim" };
  }

  if (pathname === "/api/approx-location") {
    if (method !== "GET") return { status: 405, error: "Method not allowed", allow: "GET" };
    if ([...url.searchParams.keys()].length > 0) return { status: 400, error: "Unsupported query parameter" };
    return { status: 200, route: "approx" };
  }

  if (pathname === "/api/overpass" || pathname === "/api/overpass/" || pathname === "/api/overpass/api/interpreter") {
    if (method !== "POST") return { status: 405, error: "Method not allowed", allow: "POST" };
    if ([...url.searchParams.keys()].length > 0) return { status: 400, error: "Unsupported query parameter" };
    return { status: 200, route: "overpass" };
  }

  if (pathname.startsWith("/api/")) return { status: 404, error: "Not found" };
  return null;
}

function parseBbox(text) {
  const parts = text.split(",");
  if (parts.length !== 4) return null;
  const nums = parts.map(parseFiniteNumber);
  if (nums.some((value) => value == null)) return null;
  const [south, west, north, east] = nums;
  if (south < -90 || north > 90 || west < -180 || east > 180) return null;
  if (!(south < north) || !(west < east)) return null;
  if (north - south > API_LIMITS.overpassBboxMaxSpan || east - west > API_LIMITS.overpassBboxMaxSpan) return null;
  return { south, west, north, east };
}

function validOverpassRegex(pattern) {
  if (!pattern || pattern.length > 80) return false;
  if (pattern.includes('"')) return false;
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "\\") {
      if (i + 1 >= pattern.length) return false;
      i += 1;
      continue;
    }
    if ("[](){}|^$*+?".includes(ch)) return false;
  }
  return true;
}

export function extractOverpassQuery(bodyText, contentType) {
  const type = (contentType || "").toLowerCase();
  if (type.includes("application/x-www-form-urlencoded") || bodyText.startsWith("data=")) {
    const params = new URLSearchParams(bodyText);
    const data = params.get("data");
    if (data == null) return null;
    return data;
  }
  return bodyText;
}

export function validateOverpassQuery(query) {
  if (typeof query !== "string") return "Overpass query is required";
  const text = query.trim();
  if (!text.includes("[out:json]")) return "Overpass query must request JSON output";
  const timeoutMatch = text.match(/\[timeout:(\d+)\]/);
  if (!timeoutMatch) return "Overpass query must set a timeout";
  const timeout = Number(timeoutMatch[1]);
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > API_LIMITS.overpassTimeoutMax) {
    return "Overpass timeout is out of range";
  }
  if (/\bout\s*;/.test(text) || /\bout\s+geom\b/.test(text) || /\bout\s+body\b/.test(text)) {
    return "Unbounded Overpass output is not allowed";
  }
  const outMatch = text.match(/out\s+center\s+(\d+)\s*;\s*$/);
  if (!outMatch) return "Overpass query must use a bounded out center limit";
  const outLimit = Number(outMatch[1]);
  if (!Number.isInteger(outLimit) || outLimit < 1 || outLimit > API_LIMITS.overpassOutLimitMax) {
    return "Overpass output limit is out of range";
  }

  const wrapped = text.match(/^\[out:json\]\[timeout:\d+\];\((.*)\);out center \d+;$/s);
  if (!wrapped) return "Overpass query structure is not allowed";
  const inner = wrapped[1];
  if (!inner) return "Overpass query must include at least one POI filter";

  const statements = inner.split(";").filter(Boolean);
  if (statements.length < 1 || statements.length > 12) return "Overpass query has an invalid filter count";

  const statementRe =
    /^(nwr\["(?:amenity|shop|name)"(?:=|~)"[^"]+"(?:,i)?\])\((-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?)\)$/;

  for (const statement of statements) {
    const match = statement.match(statementRe);
    if (!match) return "Overpass query contains an unsupported filter";
    const filter = match[1];
    const box = parseBbox(match[2]);
    if (!box) return "Overpass bounding box is invalid";
    if (OVERPASS_EXACT_FILTERS.has(filter)) continue;
    const regexMatch = filter.match(/^nwr\["(name|amenity|shop)"~"([^"]*)",i\]$/);
    if (!regexMatch || !validOverpassRegex(regexMatch[2])) {
      return "Overpass query contains an unsupported filter";
    }
  }
  return null;
}

async function readBodyWithLimit(request, maxBytes) {
  const declared = request.headers.get("Content-Length");
  if (declared != null && declared !== "") {
    const length = Number(declared);
    if (!Number.isFinite(length) || length < 0) return { error: jsonError(400, "Invalid Content-Length") };
    if (length > maxBytes) return { error: jsonError(413, "Request body too large") };
  }
  if (!request.body) return { text: "" };

  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        /* ignore */
      }
      return { error: jsonError(413, "Request body too large") };
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { text: new TextDecoder().decode(bytes), bytes };
}

function upstreamHeaders(request) {
  const headers = new Headers();
  const ct = request.headers.get("Content-Type");
  if (ct) headers.set("Content-Type", ct);
  headers.set("Accept", "application/json");
  headers.set("User-Agent", UA);
  headers.set("Accept-Language", request.headers.get("Accept-Language") || "en");
  return headers;
}

function combineSignals(signals) {
  const active = signals.filter(Boolean);
  if (active.length === 1) return active[0];
  if (typeof AbortSignal.any === "function") return AbortSignal.any(active);
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  for (const signal of active) {
    if (signal.aborted) {
      controller.abort();
      break;
    }
    signal.addEventListener("abort", onAbort, { once: true });
  }
  return controller.signal;
}

async function forward(target, method, headers, body, timeoutMs, signal) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const init = {
    method,
    headers,
    redirect: "manual",
    signal: combineSignals([timeout, signal]),
  };
  if (method === "POST") init.body = body;
  return fetch(target, init);
}

function isRedirect(status) {
  return status >= 300 && status < 400;
}

async function readJsonPayload(response) {
  if (isRedirect(response.status)) {
    return { error: jsonError(502, "Upstream redirect rejected") };
  }
  const text = await response.text();
  try {
    const parsed = JSON.parse(text);
    if (parsed === null || (typeof parsed !== "object" && !Array.isArray(parsed))) {
      return { error: jsonError(502, "Upstream returned non-JSON") };
    }
    return { text, parsed };
  } catch {
    return { error: jsonError(502, "Upstream returned non-JSON") };
  }
}

function getCache() {
  try {
    if (typeof caches !== "undefined" && caches && caches.default) return caches.default;
  } catch {
    /* Cache API unavailable */
  }
  return null;
}

function normalizeSearch(searchParams) {
  const entries = [...searchParams.entries()].sort(([a], [b]) => a.localeCompare(b));
  return new URLSearchParams(entries).toString();
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function cacheKeyForGet(url) {
  const normalized = `${url.origin}${url.pathname}?${normalizeSearch(url.searchParams)}`;
  return new Request(normalized, { method: "GET" });
}

async function cacheKeyForOverpass(query) {
  const hash = await sha256Hex(query.trim());
  return new Request(`https://haloway.cache/overpass/${hash}`, { method: "GET" });
}

async function matchCache(key) {
  const cache = getCache();
  if (!cache) return null;
  try {
    const hit = await cache.match(key);
    if (!hit) return null;
    const text = await hit.text();
    return jsonResponse(text, 200, { "X-Haloway-Cache": "HIT" });
  } catch {
    return null;
  }
}

async function storeCache(key, response, ctx) {
  const cache = getCache();
  if (!cache) return;
  try {
    const copy = response.clone();
    const put = cache.put(key, copy);
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(put);
    else await put;
  } catch {
    /* ignore cache write failures */
  }
}

async function simpleProxy(request, url, upstreamBase, ctx) {
  const cacheKey = await cacheKeyForGet(url);
  const cached = await matchCache(cacheKey);
  if (cached) return cached;

  const rest = url.pathname.replace(/^\/api\/(?:osrm|nominatim)/, "");
  const upstream = await forward(upstreamBase + rest + url.search, "GET", upstreamHeaders(request), undefined, 20000);
  const payload = await readJsonPayload(upstream);
  if (payload.error) return payload.error;
  if (!upstream.ok) return jsonResponse(payload.text, upstream.status >= 400 ? upstream.status : 502);
  const response = jsonResponse(payload.text, 200);
  await storeCache(cacheKey, response, ctx);
  return response;
}

const OSM_TYPE = { node: "N", way: "W", relation: "R" };

function nominatimToPhoton(geojson) {
  const features = (geojson.features || []).map((f) => {
    const p = f.properties || {};
    const a = p.address || {};
    const props = {
      osm_type: OSM_TYPE[p.osm_type] || p.osm_type,
      osm_id: p.osm_id,
      osm_key: p.category,
      osm_value: p.type,
      type: p.addresstype || p.type,
      name: p.name || undefined,
      housenumber: a.house_number,
      street: a.road || a.pedestrian || a.street,
      district: a.suburb || a.neighbourhood || a.quarter,
      city: a.city || a.town || a.village || a.hamlet || a.municipality,
      county: a.county,
      state: a.state,
      postcode: a.postcode,
      country: a.country,
      countrycode: a.country_code ? a.country_code.toUpperCase() : undefined,
    };
    for (const k of Object.keys(props)) if (props[k] === undefined || props[k] === "") delete props[k];
    let geometry = f.geometry;
    if (!geometry || geometry.type !== "Point") {
      const c = f.geometry && f.geometry.coordinates;
      geometry = { type: "Point", coordinates: Array.isArray(c) && typeof c[0] === "number" ? c : [0, 0] };
    }
    return { type: "Feature", properties: props, geometry };
  });
  return { type: "FeatureCollection", features };
}

async function photonFallbackToNominatim(url) {
  const isReverse = url.pathname === "/api/photon/reverse";
  const src = url.searchParams;
  const q = new URLSearchParams({ format: "geojson", addressdetails: "1" });
  let path;
  if (isReverse) {
    path = "/reverse";
    if (src.get("lat")) q.set("lat", src.get("lat"));
    if (src.get("lon")) q.set("lon", src.get("lon"));
  } else {
    path = "/search";
    if (src.get("q")) q.set("q", src.get("q"));
    q.set("limit", src.get("limit") || "10");
    const lat = parseFloat(src.get("lat"));
    const lon = parseFloat(src.get("lon"));
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      const d = 0.5;
      q.set("viewbox", [lon - d, lat + d, lon + d, lat - d].join(","));
    }
    if (src.get("lang")) q.set("accept-language", src.get("lang"));
  }
  const headers = new Headers({ "User-Agent": UA, Accept: "application/json" });
  const r = await forward("https://nominatim.openstreetmap.org" + path + "?" + q.toString(), "GET", headers, undefined, 10000);
  const payload = await readJsonPayload(r);
  if (payload.error) return payload.error;
  if (!r.ok) return jsonError(502, "Geocoding unavailable");
  const gj = payload.parsed;
  const wrapped = isReverse && gj && gj.type === "Feature" ? { features: [gj] } : gj;
  return jsonResponse(nominatimToPhoton(wrapped || {}), 200, { "X-Haloway-Upstream": "nominatim-fallback" });
}

async function photonProxy(request, url, ctx) {
  const cacheKey = await cacheKeyForGet(url);
  const cached = await matchCache(cacheKey);
  if (cached) return cached;

  const rest = url.pathname.slice("/api/photon".length) || "/";
  for (const host of PHOTON_HOSTS) {
    try {
      const r = await forward(host + rest + url.search, "GET", upstreamHeaders(request), undefined, 6000);
      if (isRedirect(r.status)) continue;
      if (r.ok) {
        const payload = await readJsonPayload(r);
        if (!payload.error) {
          const response = jsonResponse(payload.text, 200, { "X-Haloway-Upstream": new URL(host).hostname });
          await storeCache(cacheKey, response, ctx);
          return response;
        }
      }
    } catch {
      /* try next */
    }
  }
  const fallback = await photonFallbackToNominatim(url);
  if (fallback.ok) await storeCache(cacheKey, fallback, ctx);
  return fallback;
}

async function overpassProxy(request, query, ctx) {
  const cacheKey = await cacheKeyForOverpass(query);
  const cached = await matchCache(cacheKey);
  if (cached) return cached;

  const body = `data=${encodeURIComponent(query)}`;
  const headers = new Headers({
    "User-Agent": UA,
    Accept: "application/json",
    "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
    "Accept-Language": request.headers.get("Accept-Language") || "en",
  });

  const winner = new AbortController();
  let emptyFallback = null;
  const attempts = OVERPASS_HOSTS.map(async (host) => {
    const r = await forward(host + "/api/interpreter", "POST", headers, body, 20000, winner.signal);
    if (isRedirect(r.status)) throw new Error("redirect");
    const payload = await readJsonPayload(r);
    if (payload.error || !r.ok || !payload.parsed || typeof payload.parsed !== "object" || Array.isArray(payload.parsed)) {
      throw new Error("bad response " + r.status);
    }
    if (!Array.isArray(payload.parsed.elements)) {
      throw new Error("bad response " + r.status);
    }
    if (payload.parsed.elements.length > 0) {
      winner.abort();
      return { host, text: payload.text };
    }
    if (!emptyFallback) emptyFallback = { host, text: payload.text };
    throw new Error("empty");
  });

  try {
    const win = await Promise.any(attempts);
    const response = jsonResponse(win.text, 200, { "X-Haloway-Upstream": new URL(win.host).hostname });
    await storeCache(cacheKey, response, ctx);
    return response;
  } catch {
    if (emptyFallback) {
      const response = jsonResponse(emptyFallback.text, 200, {
        "X-Haloway-Upstream": new URL(emptyFallback.host).hostname,
      });
      await storeCache(cacheKey, response, ctx);
      return response;
    }
    return jsonError(502, "All Overpass mirrors failed");
  }
}

function parseCfCoordinate(value, min, max) {
  if (value == null || value === "") return null;
  const number = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(number) || number < min || number > max) return null;
  return number;
}

export function approxLocationFromRequest(request) {
  const cf = request && request.cf ? request.cf : null;
  if (!cf) return { available: false };
  const latitude = parseCfCoordinate(cf.latitude, -90, 90);
  const longitude = parseCfCoordinate(cf.longitude, -180, 180);
  if (latitude == null || longitude == null) return { available: false };
  const payload = { available: true, latitude, longitude };
  if (cf.city) payload.city = String(cf.city);
  if (cf.region) payload.region = String(cf.region);
  if (cf.country) payload.country = String(cf.country);
  return payload;
}

function approxLocationResponse(request) {
  return jsonResponse(approxLocationFromRequest(request), 200, { "Cache-Control": "no-store" });
}

function withAssetHeaders(response) {
  const headers = new Headers(response.headers);
  applySecurityHeaders(headers);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function waitlistJson(payload, status, extra) {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  applySecurityHeaders(headers);
  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      if (key.toLowerCase() === "set-cookie") headers.append("Set-Cookie", value);
      else headers.set(key, value);
    }
  }
  return new Response(JSON.stringify(payload), { status, headers });
}

function waitlistError(status, error, extra) {
  return waitlistJson({ error }, status, extra);
}

function allowMemoryWaitlist(env) {
  return Boolean(env && (env.WAITLIST_ALLOW_MEMORY === true || env.WAITLIST_ALLOW_MEMORY === "1"));
}

function waitlistDb(env) {
  if (env && env.WAITLIST_DB && typeof env.WAITLIST_DB.prepare === "function") return env.WAITLIST_DB;
  if (allowMemoryWaitlist(env)) return memoryWaitlistDb;
  return null;
}

function checkWaitlistRateLimit(ip, kind) {
  const now = Date.now();
  const buckets = kind === "status" ? waitlistStatusRateBuckets : waitlistPostRateBuckets;
  const key = `${ip || "unknown"}:${kind}`;
  let bucket = buckets.get(key);
  if (!bucket || now - bucket.start >= WAITLIST_LIMITS.rateWindowMs) {
    bucket = { start: now, count: 0 };
    buckets.set(key, bucket);
  }
  bucket.count += 1;
  if (buckets.size > 5000) {
    for (const [entryKey, entry] of buckets) {
      if (now - entry.start >= WAITLIST_LIMITS.rateWindowMs) buckets.delete(entryKey);
    }
  }
  if (bucket.count > WAITLIST_LIMITS.rateLimit) {
    return Math.max(1, Math.ceil((bucket.start + WAITLIST_LIMITS.rateWindowMs - now) / 1000));
  }
  return 0;
}

function waitlistConfigError(env) {
  if (!cookieSecret(env)) return waitlistError(503, "Waitlist unavailable");
  if (!waitlistDb(env)) return waitlistError(503, "Waitlist unavailable");
  return null;
}

function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function isValidWaitlistEmail(value) {
  const email = normalizeEmail(value);
  if (!email || email.length > WAITLIST_LIMITS.emailMaxLength) return false;
  if (email.includes("..") || email.startsWith(".") || email.endsWith(".")) return false;
  return /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(
    email,
  );
}

function isReferralCode(value) {
  return typeof value === "string" && /^[A-Za-z0-9]{6,16}$/.test(value);
}

function randomReferralCode() {
  const bytes = new Uint8Array(WAITLIST_LIMITS.referralCodeLength);
  crypto.getRandomValues(bytes);
  let code = "";
  for (const byte of bytes) code += REFERRAL_ALPHABET[byte % REFERRAL_ALPHABET.length];
  return code;
}

function bytesToBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function timingSafeEqual(left, right) {
  const a = String(left);
  const b = String(right);
  const length = Math.max(a.length, b.length);
  let mismatch = a.length === b.length ? 0 : 1;
  for (let i = 0; i < length; i += 1) {
    mismatch |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return mismatch === 0;
}

async function hmacSha256(secret, payload) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return bytesToBase64Url(new Uint8Array(signature));
}

function cookieSecret(env) {
  const secret = env && typeof env.WAITLIST_COOKIE_SECRET === "string" ? env.WAITLIST_COOKIE_SECRET.trim() : "";
  return secret || "";
}

function isLocalHttpHost(hostname) {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
}

function shouldSecureCookie(requestUrl) {
  if (requestUrl.protocol === "https:") return true;
  return !isLocalHttpHost(requestUrl.hostname);
}

async function issueBetaCookie(session, env, requestUrl) {
  const secret = cookieSecret(env);
  if (!secret) throw new Error("WAITLIST_COOKIE_SECRET is required");
  const issuedAt = Math.floor(Date.now() / 1000);
  const payload =
    session.scope === "demo" ? `d.demo.${issuedAt}` : `m.${session.referralCode}.${issuedAt}`;
  const token = `s1.${payload}.${await hmacSha256(secret, payload)}`;
  const parts = [
    `${WAITLIST_LIMITS.cookieName}=${token}`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
    `Max-Age=${WAITLIST_LIMITS.cookieMaxAge}`,
  ];
  if (shouldSecureCookie(requestUrl)) parts.push("Secure");
  return parts.join("; ");
}

function readCookie(request, name) {
  const header = request.headers.get("Cookie") || "";
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    if (trimmed.slice(0, eq) === name) return trimmed.slice(eq + 1);
  }
  return "";
}

export async function verifyBetaAccessCookie(request, env) {
  const token = readCookie(request, WAITLIST_LIMITS.cookieName);
  if (!token) return null;
  const secret = cookieSecret(env);
  if (!secret) return null;
  const now = Math.floor(Date.now() / 1000);

  const member = token.match(/^s1\.m\.([A-Za-z0-9]{6,16})\.(\d+)\.([A-Za-z0-9_-]+)$/);
  if (member) {
    const [, referralCode, issuedRaw, signature] = member;
    const issuedAt = Number(issuedRaw);
    if (!Number.isInteger(issuedAt) || issuedAt > now + 300 || now - issuedAt > WAITLIST_LIMITS.cookieMaxAge) return null;
    const expected = await hmacSha256(secret, `m.${referralCode}.${issuedAt}`);
    if (!timingSafeEqual(signature, expected)) return null;
    return { scope: "member", referralCode, issuedAt };
  }

  const demo = token.match(/^s1\.d\.demo\.(\d+)\.([A-Za-z0-9_-]+)$/);
  if (!demo) return null;
  const issuedAt = Number(demo[1]);
  if (!Number.isInteger(issuedAt) || issuedAt > now + 300 || now - issuedAt > WAITLIST_LIMITS.cookieMaxAge) return null;
  const expected = await hmacSha256(secret, `d.demo.${issuedAt}`);
  if (!timingSafeEqual(demo[2], expected)) return null;
  return { scope: "demo", issuedAt };
}

async function parseJsonBody(request, maxBytes) {
  const body = await readBodyWithLimit(request, maxBytes);
  if (body.error) {
    const status = body.error.status;
    const payload = await body.error.json().catch(() => ({ error: "Invalid request" }));
    return { error: waitlistError(status, payload.error || "Invalid request") };
  }
  if (!body.text || !body.text.trim()) return { error: waitlistError(400, "JSON body is required") };
  try {
    const parsed = JSON.parse(body.text);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { error: waitlistError(400, "JSON body must be an object") };
    }
    return { value: parsed };
  } catch {
    return { error: waitlistError(400, "Invalid JSON") };
  }
}

async function lookupSignupByEmail(db, email) {
  return db.prepare("SELECT id, email, referral_code, favorite_stop, referred_by FROM waitlist_signups WHERE email = ?").bind(email).first();
}

async function lookupSignupByCode(db, referralCode) {
  return db
    .prepare("SELECT id, email, referral_code, favorite_stop, referred_by FROM waitlist_signups WHERE referral_code = ?")
    .bind(referralCode)
    .first();
}

async function resolveReferredBy(db, rawRef, email) {
  if (!isReferralCode(rawRef)) return null;
  const referrer = await lookupSignupByCode(db, rawRef);
  if (!referrer) return null;
  if (referrer.email === email) return null;
  return referrer.referral_code;
}

async function insertSignup(db, { email, referredBy }) {
  const now = new Date().toISOString();
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const referralCode = randomReferralCode();
    try {
      await db
        .prepare(
          "INSERT INTO waitlist_signups (email, marketing_opt_in, referral_code, referred_by, favorite_stop, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(email, 1, referralCode, referredBy, null, now, now)
        .run();
      return { referralCode, favoriteStop: null };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/UNIQUE constraint failed: waitlist_signups.email/i.test(message)) {
        const existing = await lookupSignupByEmail(db, email);
        if (existing) return { duplicate: true, existing };
      }
      if (!/UNIQUE constraint failed: waitlist_signups.referral_code/i.test(message)) throw error;
    }
  }
  throw new Error("Unable to allocate referral code");
}

async function duplicateSignupResponse(request, env, url, existing) {
  const session = await verifyBetaAccessCookie(request, env);
  if (session && session.scope === "member" && session.referralCode === existing.referral_code) {
    return waitlistJson(
      {
        ok: true,
        unlocked: true,
        alreadyJoined: true,
        referralCode: existing.referral_code,
        favoriteStop: existing.favorite_stop ?? null,
      },
      200,
      { "Set-Cookie": await issueBetaCookie({ scope: "member", referralCode: existing.referral_code }, env, url) },
    );
  }
  return waitlistJson(
    { ok: true, unlocked: true },
    200,
    { "Set-Cookie": await issueBetaCookie({ scope: "demo" }, env, url) },
  );
}

async function handleWaitlistSignup(request, env, url) {
  if (request.method !== "POST") return waitlistError(405, "Method not allowed", { Allow: "POST" });
  const parsed = await parseJsonBody(request, WAITLIST_LIMITS.bodyBytes);
  if (parsed.error) return parsed.error;
  const email = normalizeEmail(parsed.value.email);
  if (!isValidWaitlistEmail(email)) return waitlistError(400, "Enter a valid email address");

  const db = waitlistDb(env);
  const existing = await lookupSignupByEmail(db, email);
  if (existing) return duplicateSignupResponse(request, env, url, existing);

  const referredBy = await resolveReferredBy(db, parsed.value.ref || url.searchParams.get("ref"), email);
  const inserted = await insertSignup(db, { email, referredBy });
  if (inserted.duplicate) return duplicateSignupResponse(request, env, url, inserted.existing);

  return waitlistJson(
    {
      ok: true,
      unlocked: true,
      alreadyJoined: false,
      referralCode: inserted.referralCode,
      favoriteStop: null,
    },
    200,
    { "Set-Cookie": await issueBetaCookie({ scope: "member", referralCode: inserted.referralCode }, env, url) },
  );
}

async function handleWaitlistPreference(request, env) {
  if (request.method !== "POST" && request.method !== "PATCH") {
    return waitlistError(405, "Method not allowed", { Allow: "POST, PATCH" });
  }
  const session = await verifyBetaAccessCookie(request, env);
  if (!session) return waitlistError(401, "Waitlist unlock required");
  if (session.scope !== "member" || !session.referralCode) return waitlistError(403, "Member session required");
  const parsed = await parseJsonBody(request, WAITLIST_LIMITS.preferenceBodyBytes);
  if (parsed.error) return parsed.error;
  const favoriteStop = parsed.value.favoriteStop;
  if (!FAVORITE_STOPS.includes(favoriteStop)) return waitlistError(400, "favoriteStop is invalid");

  const db = waitlistDb(env);
  const existing = await lookupSignupByCode(db, session.referralCode);
  if (!existing) return waitlistError(401, "Waitlist unlock required");
  const updatedAt = new Date().toISOString();
  await db
    .prepare("UPDATE waitlist_signups SET favorite_stop = ?, updated_at = ? WHERE referral_code = ?")
    .bind(favoriteStop, updatedAt, session.referralCode)
    .run();
  return waitlistJson({ ok: true, favoriteStop, referralCode: session.referralCode }, 200);
}

async function handleWaitlistStatus(request, env) {
  if (request.method !== "GET") return waitlistError(405, "Method not allowed", { Allow: "GET" });
  const session = await verifyBetaAccessCookie(request, env);
  if (!session) return waitlistJson({ unlocked: false }, 200);
  if (session.scope !== "member" || !session.referralCode) {
    return waitlistJson({ unlocked: true }, 200);
  }
  const db = waitlistDb(env);
  const existing = await lookupSignupByCode(db, session.referralCode);
  return waitlistJson(
    {
      unlocked: true,
      referralCode: session.referralCode,
      favoriteStop: existing ? existing.favorite_stop ?? null : null,
    },
    200,
  );
}

async function handleWaitlistApi(request, env, url) {
  const configError = waitlistConfigError(env);
  if (configError) return configError;
  const kind = url.pathname === "/api/waitlist/status" ? "status" : "post";
  const retryAfter = checkWaitlistRateLimit(clientIp(request), kind);
  if (retryAfter) {
    return waitlistError(429, "Too many requests", { "Retry-After": String(retryAfter) });
  }
  if ([...url.searchParams.keys()].length > 0 && url.pathname !== "/api/waitlist") {
    return waitlistError(400, "Unsupported query parameter");
  }
  if (url.pathname === "/api/waitlist") {
    if ([...url.searchParams.keys()].some((key) => key !== "ref")) {
      return waitlistError(400, "Unsupported query parameter");
    }
    return handleWaitlistSignup(request, env, url);
  }
  if (url.pathname === "/api/waitlist/preference") return handleWaitlistPreference(request, env);
  if (url.pathname === "/api/waitlist/status") return handleWaitlistStatus(request, env);
  return waitlistError(404, "Not found");
}

function waitlistRedirect(url) {
  const target = new URL("/waitlist", url.origin);
  const ref = url.searchParams.get("ref");
  if (ref) target.searchParams.set("ref", ref);
  const headers = new Headers({ Location: `${target.pathname}${target.search}` });
  applySecurityHeaders(headers);
  headers.set("Cache-Control", "no-store");
  return new Response(null, { status: 302, headers });
}

function isPublicSpaPath(pathname) {
  return pathname === "/waitlist" || pathname === "/waitlist/" || pathname === "/privacy" || pathname === "/privacy/";
}

function isStaticAssetPath(pathname) {
  if (pathname.startsWith("/assets/")) return true;
  if (pathname === "/index.html") return false;
  return pathname.includes(".");
}

function isSpaPath(pathname) {
  if (pathname === "/index.html") return true;
  if (isPublicSpaPath(pathname)) return true;
  return !isStaticAssetPath(pathname) && !pathname.startsWith("/api/");
}

async function serveSpaIndex(request, env) {
  const indexUrl = new URL("/index.html", request.url);
  const asset = await env.ASSETS.fetch(new Request(indexUrl, { method: "GET", headers: request.headers }));
  if (asset.ok) return withAssetHeaders(asset);
  return withAssetHeaders(await env.ASSETS.fetch(request));
}

async function handlePageRequest(request, env, url) {
  if (!env || !env.ASSETS || typeof env.ASSETS.fetch !== "function") {
    return jsonError(500, "Static assets unavailable");
  }

  if (isPublicSpaPath(url.pathname) && (request.method === "GET" || request.method === "HEAD")) {
    return serveSpaIndex(request, env);
  }

  if (isSpaPath(url.pathname) && (request.method === "GET" || request.method === "HEAD")) {
    const session = await verifyBetaAccessCookie(request, env);
    if (!session) return waitlistRedirect(url);
    return serveSpaIndex(request, env);
  }

  return withAssetHeaders(await env.ASSETS.fetch(request));
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/api/waitlist" || url.pathname.startsWith("/api/waitlist/")) {
      try {
        return await handleWaitlistApi(request, env, url);
      } catch {
        return waitlistError(500, "Waitlist unavailable");
      }
    }

    if (url.pathname.startsWith("/api/")) {
      const retryAfter = checkRateLimit(clientIp(request), request.method);
      if (retryAfter) {
        return jsonError(429, "Too many requests", { "Retry-After": String(retryAfter) });
      }

      const verdict = validateApiRequest(request.method, url);
      if (!verdict || verdict.status !== 200) {
        const extra = verdict && verdict.allow ? { Allow: verdict.allow } : undefined;
        return jsonError(verdict ? verdict.status : 404, verdict ? verdict.error : "Not found", extra);
      }

      try {
        if (verdict.route === "overpass") {
          const declared = request.headers.get("Content-Length");
          if (declared != null && declared !== "" && Number(declared) > API_LIMITS.overpassBodyBytes) {
            return jsonError(413, "Request body too large");
          }
          const body = await readBodyWithLimit(request, API_LIMITS.overpassBodyBytes);
          if (body.error) return body.error;
          const query = extractOverpassQuery(body.text, request.headers.get("Content-Type"));
          const queryError = validateOverpassQuery(query);
          if (queryError) return jsonError(400, queryError);
          return await overpassProxy(request, query, ctx);
        }
        if (verdict.route === "approx") return approxLocationResponse(request);
        if (verdict.route === "photon") return await photonProxy(request, url, ctx);
        if (verdict.route === "osrm") return await simpleProxy(request, url, "https://router.project-osrm.org", ctx);
        return await simpleProxy(request, url, "https://nominatim.openstreetmap.org", ctx);
      } catch {
        return jsonError(502, "Upstream request failed");
      }
    }

    return handlePageRequest(request, env, url);
  },
};
