import { useAppStore } from '@/stores/app';
import { useColorScheme as useColorSchemeCore } from 'react-native';

export const useColorScheme = () => {
  const appearance = useAppStore((state) => state.appearance);
  const coreScheme = useColorSchemeCore();

  if (appearance === 'light' || appearance === 'dark') {
    return appearance;
  }

  return coreScheme === 'unspecified' ? 'light' : coreScheme;
};
