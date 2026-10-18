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

export function parseGeoPoint(value: unknown): LatLngPoint | null {
  if (value == null) return null;

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;

    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return parseGeoPoint(JSON.parse(trimmed));
      } catch {
        // fall through to WKT / EWKT
      }
    }

    const match = trimmed.match(/POINT\s*\(\s*([-\d.]+)\s+([-\d.]+)\s*\)/i);
    if (!match) return null;
    return pointFromLngLat(match[1], match[2]);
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
