/**
 * Campus bias centers for Places search, used only when the device
 * location is unknown (permission denied, services off, simulator).
 *
 * A student who denies location should still see places near THEIR campus,
 * not Purdue's. The orderer/walker screens resolve the center from the
 * student's verified campus email domain and pass it as the bias; the
 * search bars keep Purdue as the last-resort fallback when no center is
 * known at all.
 */
import type { LatLngPoint } from './geo.ts';

/** Purdue University, West Lafayette — the original campus. */
export const PURDUE_CAMPUS_CENTER: LatLngPoint = {
  latitude: 40.4259,
  longitude: -86.9201,
};

/** University of Cincinnati, Main Campus (Cincinnati, OH). */
export const UC_CAMPUS_CENTER: LatLngPoint = {
  latitude: 39.1312,
  longitude: -84.5159,
};

const CAMPUS_CENTERS: Array<{ domains: string[]; center: LatLngPoint }> = [
  { domains: ['uc.edu'], center: UC_CAMPUS_CENTER },
];

/**
 * Picks the campus center matching a student's school email domain.
 * Subdomains count (mail.uc.edu is still UC). Anything unrecognized —
 * including a missing or malformed email — falls back to Purdue.
 */
export function campusCenterForEmail(email: string | null | undefined): LatLngPoint {
  const domain = (email ?? '').trim().toLowerCase().split('@')[1] ?? '';
  if (!domain) return PURDUE_CAMPUS_CENTER;
  for (const entry of CAMPUS_CENTERS) {
    if (entry.domains.some((d) => domain === d || domain.endsWith(`.${d}`))) {
      return entry.center;
    }
  }
  return PURDUE_CAMPUS_CENTER;
}
