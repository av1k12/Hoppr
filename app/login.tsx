import AuthView from '@/components/AuthView';
import { Stack } from 'expo-router';

export default function LoginScreen() {
  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <AuthView />
    </>
  );
}
