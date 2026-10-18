import { create } from 'zustand';

type NetworkStore = {
  isConnected: boolean;
  setConnected: (isConnected: boolean) => void;
};

export const useNetworkStore = create<NetworkStore>((set) => ({
  isConnected: true,
  setConnected: (isConnected) => set({ isConnected }),
}));

export function isOnlineFromNetInfo(state: {
  isConnected: boolean | null;
  isInternetReachable: boolean | null;
}) {
  return state.isConnected !== false && state.isInternetReachable !== false;
}
