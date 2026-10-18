import { useAppStore } from '@/stores/app';

export function useColorScheme() {
  const appearance = useAppStore((state) => state.appearance);
  if (appearance === 'dark') return 'dark';
  return 'light';
}
