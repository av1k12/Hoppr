import { useRealtimeReconnect } from '@/hooks/useRealtimeReconnect';
import { LatLngPoint, parseGeoPoint } from '@/lib/geo';
import { removeRealtimeChannel } from '@/lib/realtime';
import { supabase } from '@/lib/supabase';
import { useCallback, useEffect, useState } from 'react';

export function useWalkerLiveLocation(walkerId?: string | null) {
  const [walkerPoint, setWalkerPoint] = useState<LatLngPoint | null>(null);
  const { realtimeEpoch } = useRealtimeReconnect();

  const handleWalkLocation = useCallback(
    (payload: { new: { current_location?: unknown; origin?: unknown } | null }) => {
      const next = payload.new;
      if (!next) return;
      setWalkerPoint(parseGeoPoint(next.current_location) ?? parseGeoPoint(next.origin));
    },
    []
  );

  useEffect(() => {
    if (!walkerId) {
      setWalkerPoint(null);
      return;
    }

    let cancelled = false;

    const loadCurrent = async () => {
      const { data } = await supabase
        .from('active_walks')
        .select('current_location, origin')
        .eq('walker_id', walkerId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (cancelled) return;
      setWalkerPoint(parseGeoPoint(data?.current_location) ?? parseGeoPoint(data?.origin));
    };

    loadCurrent();

    const poll = setInterval(() => {
      void loadCurrent();
    }, 3000);

    const channel = supabase
      .channel(`walker-location-${walkerId}-${realtimeEpoch}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'active_walks',
          filter: `walker_id=eq.${walkerId}`,
        },
        handleWalkLocation
      )
      .subscribe();

    return () => {
      cancelled = true;
      clearInterval(poll);
      removeRealtimeChannel(channel);
    };
  }, [walkerId, realtimeEpoch, handleWalkLocation]);

  return walkerPoint;
}
