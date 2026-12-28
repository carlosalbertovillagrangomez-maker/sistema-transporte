// Firestore accepts at most 1 MiB per document. Reserve space for subsequent
// operational updates and GPS data; only compact geometry, never trip details.
const NEW_ROUTE_BUDGET = 512 * 1024;
const EDIT_ROUTE_BUDGET = 896 * 1024;
const EARTH_RADIUS = 6371008.8;
const DEG = Math.PI / 180;
const byteLength = value => new TextEncoder().encode(value).length;
const stringSize = value => byteLength(value) + 1;

function valueSize(value) {
  if (value == null || typeof value === 'boolean') return 1;
  if (typeof value === 'number' || value instanceof Date || typeof value?.toMillis === 'function') return 8;
  if (typeof value === 'string') return stringSize(value);
  if (Array.isArray(value)) return value.reduce((sum, item) => sum + valueSize(item), 0);
  if (ArrayBuffer.isView(value)) return value.byteLength;
  if (typeof value === 'object') return 32 + Object.entries(value)
    .reduce((sum, [key, item]) => sum + stringSize(key) + valueSize(item), 0);
  return 0;
}

export function estimateRouteDocumentBytes(route) {
  // Includes a conservative allowance for document path/record overhead.
  return 256 + valueSize(route);
}

const validPoint = p => p && Number.isFinite(p.lat) && Number.isFinite(p.lng)
  && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180;

function encodeSigned(value) {
  let n = value < 0 ? -value * 2 - 1 : value * 2;
  let out = '';
  while (n >= 32) {
    out += String.fromCharCode((n % 32) + 95);
    n = Math.floor(n / 32);
  }
  return out + String.fromCharCode(n + 63);
}

// Standard encoded polyline at six decimal places (~0.11 m latitude).
export function encodeGeometryPolyline6(points) {
  let lat = 0, lng = 0, encoded = '';
  for (const p of points) {
    const nextLat = Math.round(p.lat * 1e6), nextLng = Math.round(p.lng * 1e6);
    encoded += encodeSigned(nextLat - lat) + encodeSigned(nextLng - lng);
    lat = nextLat;
    lng = nextLng;
  }
  return encoded;
}

function wrappedLng(delta) {
  return ((delta + 540) % 360) - 180;
}

function distanceSquared(a, b) {
  const x = wrappedLng(a.lng - b.lng) * DEG * EARTH_RADIUS * Math.cos((a.lat + b.lat) * DEG / 2);
  const y = (a.lat - b.lat) * DEG * EARTH_RADIUS;
  return x*x + y*y;
}

function segmentDistanceSquared(p, a, b) {
  const lonScale = DEG * EARTH_RADIUS * Math.cos((a.lat + b.lat) * DEG / 2);
  const latScale = DEG * EARTH_RADIUS;
  const bx = wrappedLng(b.lng - a.lng) * lonScale, by = (b.lat - a.lat) * latScale;
  const px = wrappedLng(p.lng - a.lng) * lonScale, py = (p.lat - a.lat) * latScale;
  const length = bx*bx + by*by;
  const t = length ? Math.max(0, Math.min(1, (px*bx + py*by) / length)) : 0;
  return (px - t*bx)**2 + (py - t*by)**2;
}

// Iterative Douglas-Peucker. Always retain endpoints and vertices nearest
// planned stops; the original stop coordinates remain untouched.
function simplifyGeometry(points, tolerance, stops) {
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  for (const stop of stops.filter(validPoint)) {
    let best = 0, bestDistance = Infinity;
    for (let i = 0; i < points.length; i++) {
      const d = distanceSquared(stop, points[i]);
      if (d < bestDistance) { best = i; bestDistance = d; }
    }
    keep[best] = 1;
  }
  const stack = [];
  let prev = 0;
  for (let i = 1; i < points.length; i++) {
    if (keep[i]) { stack.push([prev, i]); prev = i; }
  }
  const limit = tolerance*tolerance;
  while (stack.length) {
    const [a, b] = stack.pop();
    let best = -1, max = limit;
    for (let i = a + 1; i < b; i++) {
      const d = segmentDistanceSquared(points[i], points[a], points[b]);
      if (d > max) { max = d; best = i; }
    }
    if (best >= 0) {
      keep[best] = 1;
      stack.push([a, best], [best, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

function stopsFor(route, snapshot) {
  return [
    ...(snapshot?.routedStopLocations || []),
    ...(route.technicalData?.routedStopLocations || []),
    snapshot?.startCoords || route.startCoords,
    ...(snapshot?.waypointsData || route.waypointsData || []),
    snapshot?.endCoords || route.endCoords
  ];
}

function compactSnapshot(snapshot, stops, tolerance) {
  const points = snapshot?.geometry;
  if (!Array.isArray(points) || points.length < 3 || !points.every(validPoint)) return snapshot;
  const geometry = simplifyGeometry(points, tolerance, stops);
  if (geometry.length >= points.length) return snapshot;
  return {
    ...snapshot, geometry,
    geometryPolyline6: snapshot.geometryPolyline6 || encodeGeometryPolyline6(points),
    geometryStorage: {
      originalPointCount: snapshot.geometryStorage?.originalPointCount || points.length,
      storedPointCount: geometry.length,
      toleranceMeters: tolerance,
      polylinePrecision: 6
    }
  };
}

export function prepareRouteForFirestore(route, {editing = false, preserveOriginal = editing} = {}) {
  const budget = editing ? EDIT_ROUTE_BUDGET : NEW_ROUTE_BUDGET;
  if (estimateRouteDocumentBytes(route) <= budget) return route;
  for (const tolerance of [1, 2, 4, 8, 12]) {
    const compact = {...route};
    if (route.technicalData) {
      compact.technicalData = compactSnapshot(route.technicalData, stopsFor(route, route.technicalData), tolerance);
    }
    if (route.originalPlan && !preserveOriginal) {
      compact.originalPlan = compactSnapshot(route.originalPlan, stopsFor(route, route.originalPlan), tolerance);
    }
    // Previous audit records and the immutable original plan must never change.
    // Only the newly appended revision can be compacted before its first write.
    if (editing && Array.isArray(route.planRevisions) && route.planRevisions.length) {
      const last = route.planRevisions.at(-1);
      const previous = last?.previousTechnicalData;
      if (previous) {
        compact.planRevisions = [...route.planRevisions.slice(0, -1), {
          ...last,
          previousTechnicalData: compactSnapshot(previous, stopsFor({
            ...route, technicalData: previous, waypointsData: [], startCoords: null, endCoords: null
          }, previous), tolerance)
        }];
      }
    }
    if (estimateRouteDocumentBytes(compact) <= budget) return compact;
  }
  throw new Error('La ruta contiene demasiados datos para guardarse incluso después de optimizar su trazado. Revisa los domicilios o divide el servicio en recorridos operativamente válidos. No se guardó esta ruta.');
}
