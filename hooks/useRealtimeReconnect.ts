import { useNetworkStore } from '@/stores/network';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';

export function useRealtimeReconnect() {
  const isConnected = useNetworkStore((state) => state.isConnected);
  const [realtimeEpoch, setRealtimeEpoch] = useState(0);
  const wasConnectedRef = useRef(isConnected);

  useFocusEffect(
    useCallback(() => {
      setRealtimeEpoch((value) => value + 1);
    }, [])
  );

  useEffect(() => {
    if (isConnected && !wasConnectedRef.current) {
      setRealtimeEpoch((value) => value + 1);
    }
    wasConnectedRef.current = isConnected;
  }, [isConnected]);

  return { isConnected, realtimeEpoch };
}
