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

export function resetRateLimitForTests() {
  rateBuckets.clear();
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

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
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

    if (!env || !env.ASSETS || typeof env.ASSETS.fetch !== "function") {
      return jsonError(500, "Static assets unavailable");
    }
    return withAssetHeaders(await env.ASSETS.fetch(request));
  },
};
