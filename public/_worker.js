// Haloway Pages advanced-mode worker: proxies /api/* to upstream OSM services, serves static assets otherwise.
const UA = "Haloway/1.0 (https://haloway-d6u.pages.dev)";
const PREFIXES = ["/api/osrm", "/api/photon", "/api/nominatim", "/api/overpass"];
const PHOTON_HOSTS = ["https://photon.komoot.io", "https://photon.lonvia.de"];
const OVERPASS_HOSTS = [
  "https://lz4.overpass-api.de",
  "https://overpass-api.de",
  "https://overpass.private.coffee",
  "https://overpass.kumi.systems",
  "https://maps.mail.ru/osm/tools/overpass",
];

function matchProxy(pathname) {
  for (const prefix of PREFIXES) {
    if (pathname === prefix || pathname.startsWith(prefix + "/")) return prefix;
  }
  return null;
}

function upstreamHeaders(request) {
  const headers = new Headers();
  const ct = request.headers.get("Content-Type");
  if (ct) headers.set("Content-Type", ct);
  headers.set("Accept", request.headers.get("Accept") || "*/*");
  headers.set("User-Agent", UA);
  headers.set("Accept-Language", request.headers.get("Accept-Language") || "en");
  return headers;
}

function respond(body, status, contentType, extra) {
  const out = new Headers();
  if (contentType) out.set("Content-Type", contentType);
  out.set("Cache-Control", "no-store");
  if (extra) for (const [k, v] of Object.entries(extra)) out.set(k, v);
  return new Response(body, { status, headers: out });
}

async function forward(target, method, headers, body, timeoutMs) {
  const init = { method, headers, redirect: "follow", signal: AbortSignal.timeout(timeoutMs) };
  if (method === "POST") init.body = body;
  return fetch(target, init);
}

// Plain pass-through proxy (OSRM, Nominatim)
async function simpleProxy(request, url, prefix, base) {
  const rest = url.pathname.slice(prefix.length);
  const body = request.method === "POST" ? await request.arrayBuffer() : undefined;
  const upstream = await forward(base + rest + url.search, request.method, upstreamHeaders(request), body, 20000);
  return respond(upstream.body, upstream.status, upstream.headers.get("Content-Type"));
}

// ---- Photon, with mirror + Nominatim fallback ----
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

async function photonFallbackToNominatim(url, rest) {
  const isReverse = rest.startsWith("/reverse");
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
    const lat = parseFloat(src.get("lat")), lon = parseFloat(src.get("lon"));
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      // bias (not restrict) toward the proximity point, ~0.5 degree box
      const d = 0.5;
      q.set("viewbox", [lon - d, lat + d, lon + d, lat - d].join(","));
    }
    if (src.get("lang")) q.set("accept-language", src.get("lang"));
  }
  const headers = new Headers({ "User-Agent": UA, Accept: "application/json" });
  const r = await forward("https://nominatim.openstreetmap.org" + path + "?" + q.toString(), "GET", headers, undefined, 10000);
  if (!r.ok) return respond(JSON.stringify({ error: "Geocoding unavailable" }), 502, "application/json");
  const gj = await r.json();
  const wrapped = isReverse && gj && gj.type === "Feature" ? { features: [gj] } : gj;
  return respond(JSON.stringify(nominatimToPhoton(wrapped || {})), 200, "application/json", { "X-Haloway-Upstream": "nominatim-fallback" });
}

async function photonProxy(request, url) {
  const rest = url.pathname.slice("/api/photon".length) || "/";
  for (const host of PHOTON_HOSTS) {
    try {
      const r = await forward(host + rest + url.search, "GET", upstreamHeaders(request), undefined, 6000);
      if (r.ok) {
        const text = await r.text();
        if (text.trim().startsWith("{")) {
          return respond(text, 200, r.headers.get("Content-Type") || "application/json", { "X-Haloway-Upstream": new URL(host).hostname });
        }
      }
    } catch (e) { /* try next */ }
  }
  return photonFallbackToNominatim(url, rest);
}

// ---- Overpass, with mirror cascade (mirrors queried in parallel; first valid JSON wins) ----
async function overpassProxy(request, url) {
  let rest = url.pathname.slice("/api/overpass".length);
  if (rest === "" || rest === "/") rest = "/api/interpreter"; // app POSTs to /api/overpass itself
  const body = request.method === "POST" ? await request.arrayBuffer() : undefined;
  const headers = upstreamHeaders(request);
  const attempts = OVERPASS_HOSTS.map(async (host) => {
    const r = await forward(host + rest + url.search, request.method, headers, body, 20000);
    const text = await r.text();
    if (r.ok && text.trim().startsWith("{")) return { host, text, contentType: r.headers.get("Content-Type") };
    throw new Error("bad response " + r.status);
  });
  try {
    const win = await Promise.any(attempts);
    return respond(win.text, 200, win.contentType || "application/json", { "X-Haloway-Upstream": new URL(win.host).hostname });
  } catch (e) {
    return respond(JSON.stringify({ error: "All Overpass mirrors failed" }), 502, "application/json");
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const prefix = matchProxy(url.pathname);
    if (prefix) {
      if (request.method !== "GET" && request.method !== "POST" && request.method !== "HEAD") {
        return new Response("Method not allowed", { status: 405 });
      }
      try {
        if (prefix === "/api/photon") return await photonProxy(request, url);
        if (prefix === "/api/overpass") return await overpassProxy(request, url);
        if (prefix === "/api/osrm") return await simpleProxy(request, url, prefix, "https://router.project-osrm.org");
        return await simpleProxy(request, url, prefix, "https://nominatim.openstreetmap.org");
      } catch (e) {
        return respond(JSON.stringify({ error: "Upstream request failed" }), 502, "application/json");
      }
    }
    if (url.pathname.startsWith("/api/")) return new Response("Not found", { status: 404 });
    return env.ASSETS.fetch(request);
  },
};
