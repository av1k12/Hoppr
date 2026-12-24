import { LatLngPoint } from '@/lib/geo';
import * as Location from 'expo-location';
import { useEffect, useRef, useState } from 'react';

/**
 * Resolves the orderer's live device location once, for biasing Places
 * autocomplete toward where the orderer actually is.
 *
 * Returns the device point when it is known, and null while it is still
 * resolving or whenever it cannot be determined. Callers must treat null
 * as "use the default bias" — never block searching on this value.
 *
 * Permission behaviour (no crash, no modal loop, no repeated prompts):
 * - Already granted: fetch the position without prompting.
 * - Not yet decided: ask exactly once, on mount.
 * - Denied (or the fetch fails): stay null silently. The system will not
 *   re-show the dialog for a denied permission, and this hook never asks
 *   again, so the user is never nagged.
 */
export function useOrdererLocationBias(): LatLngPoint | null {
  const [biasCenter, setBiasCenter] = useState<LatLngPoint | null>(null);
  const cancelledRef = useRef(false);

  useEffect(() => {
    cancelledRef.current = false;

    void (async () => {
      try {
        const current = await Location.getForegroundPermissionsAsync();
        let status = current.status;
        if (status === 'undetermined') {
          const requested = await Location.requestForegroundPermissionsAsync();
          status = requested.status;
        }
        if (status !== 'granted') return;
        if (cancelledRef.current) return;

        const position = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
        });
        if (cancelledRef.current) return;

        const { latitude, longitude } = position.coords;
        if (Number.isFinite(latitude) && Number.isFinite(longitude)) {
          setBiasCenter({ latitude, longitude });
        }
      } catch {
        // Location unavailable (services off, timeout, simulator without a
        // fix): stay on the default bias. Never throw from this hook.
      }
    })();

    return () => {
      cancelledRef.current = true;
    };
  }, []);

  return biasCenter;
}
