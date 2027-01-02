import { supabase } from '@/lib/supabase';
import { LatLngPoint, toEwktPoint } from '@/lib/geo';
import * as Location from 'expo-location';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, AppStateStatus } from 'react-native';

type UseWalkerLocationWatchOptions = {
  enabled: boolean;
  walkId?: string | null;
  onError?: (message: string) => void;
};

async function resolveWalkId(knownId?: string | null) {
  if (knownId) return knownId;

  const { data: userData } = await supabase.auth.getUser();
  const userId = userData?.user?.id;
  if (!userId) return null;

  const { data } = await supabase
    .from('active_walks')
    .select('id')
    .eq('walker_id', userId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  return data?.id ?? null;
}

async function publishLocation(walkId: string, longitude: number, latitude: number) {
  const { error } = await supabase
    .from('active_walks')
    .update({ current_location: toEwktPoint(longitude, latitude) })
    .eq('id', walkId);

  return error?.message ?? null;
}

export function useWalkerLocationWatch({
  enabled,
  walkId,
  onError,
}: UseWalkerLocationWatchOptions) {
  const subscriptionRef = useRef<Location.LocationSubscription | null>(null);
  const publishingRef = useRef(false);
  const walkIdRef = useRef<string | null>(walkId ?? null);
  const cancelledRef = useRef(false);
  const shouldWatchRef = useRef(false);
  const onErrorRef = useRef(onError);
  const reportedErrorRef = useRef(false);
  const [currentPoint, setCurrentPoint] = useState<LatLngPoint | null>(null);

  useEffect(() => {
    walkIdRef.current = walkId ?? null;
  }, [walkId]);

  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  const reportError = useCallback((message: string) => {
    if (reportedErrorRef.current) return;
    reportedErrorRef.current = true;
    onErrorRef.current?.(message);
  }, []);

  const onLocation = useCallback(
    async (position: Location.LocationObject) => {
      if (cancelledRef.current || !shouldWatchRef.current) return;

      setCurrentPoint({
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
      });

      if (publishingRef.current) return;

      if (!walkIdRef.current) {
        const resolved = await resolveWalkId(null);
        if (resolved) walkIdRef.current = resolved;
      }
      if (!walkIdRef.current) return;

      publishingRef.current = true;
      try {
        // A failed publish is transient — the watch fires again in a few
        // seconds and retries. It must never pop an alert over whatever
        // screen the walker is on (an aborted fetch surfaces as
        // "fetch failed: cancelled" and is not something they can act on).
        await publishLocation(
          walkIdRef.current,
          position.coords.longitude,
          position.coords.latitude
        );
      } finally {
        publishingRef.current = false;
      }
    },
    [reportError]
  );

  useEffect(() => {
    if (!enabled) {
      subscriptionRef.current?.remove();
      subscriptionRef.current = null;
      setCurrentPoint(null);
      reportedErrorRef.current = false;
      return;
    }

    cancelledRef.current = false;
    shouldWatchRef.current = true;
    reportedErrorRef.current = false;

    const stopWatching = () => {
      shouldWatchRef.current = false;
      subscriptionRef.current?.remove();
      subscriptionRef.current = null;
    };

    const startWatching = async () => {
      if (cancelledRef.current || subscriptionRef.current) return;
      shouldWatchRef.current = true;

      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') {
        reportError('Location permission is required so the requester can track your delivery.');
        return;
      }
      if (cancelledRef.current || !shouldWatchRef.current) return;

      let resolvedWalkId = await resolveWalkId(walkIdRef.current);
      if (cancelledRef.current || !shouldWatchRef.current) return;
      if (!resolvedWalkId) {
        await new Promise((resolve) => setTimeout(resolve, 400));
        if (cancelledRef.current || !shouldWatchRef.current) return;
        resolvedWalkId = await resolveWalkId(walkIdRef.current);
      }
      if (resolvedWalkId) {
        walkIdRef.current = resolvedWalkId;
      } else {
        reportError('No active walk found to publish your location.');
      }

      const initial = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });
      if (cancelledRef.current || !shouldWatchRef.current) return;
      setCurrentPoint({
        latitude: initial.coords.latitude,
        longitude: initial.coords.longitude,
      });
      if (walkIdRef.current) {
        // Same as above: a failed publish retries on the next tick and
        // never alerts. Only permission and a missing walk are reported,
        // because those are things the walker can actually act on.
        await publishLocation(
          walkIdRef.current,
          initial.coords.longitude,
          initial.coords.latitude
        );
      }

      const subscription = await Location.watchPositionAsync(
        {
          accuracy: Location.Accuracy.Balanced,
          timeInterval: 5000,
          distanceInterval: 8,
        },
        onLocation
      );

      if (cancelledRef.current || !shouldWatchRef.current) {
        subscription.remove();
        return;
      }
      subscriptionRef.current = subscription;
    };

    startWatching();

    const onAppState = (state: AppStateStatus) => {
      if (state === 'active') {
        startWatching();
        return;
      }
      stopWatching();
    };

    const appState = AppState.addEventListener('change', onAppState);

    return () => {
      cancelledRef.current = true;
      appState.remove();
      stopWatching();
    };
  }, [enabled, onLocation, reportError, walkId]);

  return currentPoint;
}
