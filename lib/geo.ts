export type LatLngPoint = {
  latitude: number;
  longitude: number;
};

export function toEwktPoint(longitude: number, latitude: number) {
  return `SRID=4326;POINT(${longitude} ${latitude})`;
}

function pointFromLngLat(longitude: unknown, latitude: unknown): LatLngPoint | null {
  const lng = Number(longitude);
  const lat = Number(latitude);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  return { latitude: lat, longitude: lng };
}

/** Decode PostGIS EWKB hex for a 2D Point (with optional SRID). */
function parseEwkbPointHex(hex: string): LatLngPoint | null {
  const clean = hex.replace(/\s/g, '');
  if (!/^[0-9a-fA-F]+$/.test(clean) || clean.length < 42) return null;

  try {
    const bytes = new Uint8Array(clean.length / 2);
    for (let i = 0; i < clean.length; i += 2) {
      bytes[i / 2] = parseInt(clean.slice(i, i + 2), 16);
    }

    const littleEndian = bytes[0] === 1;
    const view = new DataView(bytes.buffer);
    const rawType = view.getUint32(1, littleEndian);
    const hasSrid = (rawType & 0x20000000) !== 0;
    const geomType = rawType & 0xff;
    if (geomType !== 1) return null; // Point only

    let offset = 5;
    if (hasSrid) offset += 4;

    if (offset + 16 > bytes.length) return null;
    const longitude = view.getFloat64(offset, littleEndian);
    const latitude = view.getFloat64(offset + 8, littleEndian);
    return pointFromLngLat(longitude, latitude);
  } catch {
    return null;
  }
}

export function parseGeoPoint(value: unknown): LatLngPoint | null {
  if (value == null) return null;

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;

    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return parseGeoPoint(JSON.parse(trimmed));
      } catch {
        // fall through to WKT / EWKT / EWKB
      }
    }

    const match = trimmed.match(/POINT\s*\(\s*([-\d.]+)\s+([-\d.]+)\s*\)/i);
    if (match) return pointFromLngLat(match[1], match[2]);

    const ewkb = parseEwkbPointHex(trimmed);
    if (ewkb) return ewkb;

    return null;
  }

  if (Array.isArray(value) && value.length >= 2) {
    return pointFromLngLat(value[0], value[1]);
  }

  if (typeof value !== 'object') return null;

  const record = value as {
    type?: unknown;
    coordinates?: unknown;
    location?: unknown;
    geometry?: unknown;
    longitude?: unknown;
    latitude?: unknown;
    lng?: unknown;
    lat?: unknown;
  };

  // GeoJSON Feature wrapper from some PostGIS / PostgREST responses.
  if (record.type === 'Feature' && record.geometry) {
    const featurePoint = parseGeoPoint(record.geometry);
    if (featurePoint) return featurePoint;
  }

  if (Array.isArray(record.coordinates) && record.coordinates.length >= 2) {
    const point = pointFromLngLat(record.coordinates[0], record.coordinates[1]);
    if (point) return point;
  }

  const direct = pointFromLngLat(record.longitude ?? record.lng, record.latitude ?? record.lat);
  if (direct) return direct;

  if (record.geometry) {
    const nested = parseGeoPoint(record.geometry);
    if (nested) return nested;
  }

  if (record.location) {
    return parseGeoPoint(record.location);
  }

  return null;
}
