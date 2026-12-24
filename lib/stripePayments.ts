/**
 * Client-side Stripe helpers. The secret key and all PaymentIntent logic
 * live in Supabase Edge Functions — the app only ever sees the publishable
 * key and PaymentIntent client secrets.
 */

export function isStripeConfigured(): boolean {
  const key = process.env.EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? '';
  if (!key) return false;
  if (/your_test_key|placeholder|changeme/i.test(key)) return false;
  return /^pk_(test|live)_[A-Za-z0-9]+/.test(key) && key.length > 24;
}
