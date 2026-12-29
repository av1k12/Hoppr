import { supabase } from '@/lib/supabase';
import { Order } from '@/types/database';
import { useState } from 'react';
import { ActivityIndicator, Alert, TouchableOpacity, View } from 'react-native';
import { Text } from '@/components/AppText';
import { theme } from '@/constants/Colors';
import { useColorScheme } from '@/components/useColorScheme';

type StripePayButtonProps = {
  disabled?: boolean;
  label: string;
  /** Creates the order in `awaiting_payment` (fees set) and returns it. */
  onCreateOrder: () => Promise<Order | null>;
  /** Called after the PaymentSheet reports success. Parent confirms the payment server-side, which flips the order to pending_match. */
  onPaid: (order: Order) => Promise<void>;
  /** Called when the sheet is cancelled or the payment fails. Parent cancels the unpaid order. */
  onUnpaid: (order: Order) => Promise<void>;
  /** Lets the parent lock the checkout sheet while payment is in flight. */
  onProcessingChange?: (processing: boolean) => void;
};

/**
 * Presents Stripe's PaymentSheet for a new order.
 *
 * Flow: create the order (awaiting_payment) -> create-payment-intent Edge
 * Function (the server derives the amount from the order row, never the
 * client) -> initPaymentSheet -> presentPaymentSheet. The sheet collects the
 * card / Apple Pay details itself; card data never touches Hoppr's servers.
 * The order only becomes matchable after the sheet reports success and the
 * parent confirms the payment server-side (confirm-order-payment verifies
 * the PaymentIntent with Stripe).
 *
 * This component is only rendered when Stripe is configured (a real
 * publishable key is set), so the StripeProvider in app/_layout.tsx is
 * mounted and useStripe() is safe to call. The SDK is required lazily,
 * matching _layout.tsx, so the app still loads in Expo Go without it.
 */
export function StripePayButton({
  disabled,
  label,
  onCreateOrder,
  onPaid,
  onUnpaid,
  onProcessingChange,
}: StripePayButtonProps) {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];
  const [processing, setProcessing] = useState(false);

  // Lazy require mirrors app/_layout.tsx: the native Stripe module is only
  // present in a dev/production build, not in Expo Go.
  const { useStripe } = require('@stripe/stripe-react-native') as typeof import(
    '@stripe/stripe-react-native'
  );
  const { initPaymentSheet, presentPaymentSheet } = useStripe();

  function setBusy(next: boolean) {
    setProcessing(next);
    onProcessingChange?.(next);
  }

  async function handlePress() {
    if (processing || disabled) return;
    setBusy(true);
    let order: Order | null = null;
    try {
      order = await onCreateOrder();
      if (!order) return;

      const { data, error } = await supabase.functions.invoke('create-payment-intent', {
        body: { order_id: order.id },
      });
      if (error) throw new Error(error.message || 'Could not start the payment.');
      const clientSecret = String((data as { client_secret?: string })?.client_secret ?? '');
      if (!clientSecret) {
        throw new Error('Could not start the payment. Try again.');
      }

      const { error: initError } = await initPaymentSheet({
        merchantDisplayName: 'Hoppr',
        paymentIntentClientSecret: clientSecret,
        // Lets redirect-based payment methods return to the app.
        returnURL: 'campusdelivery://stripe-redirect',
      });
      if (initError) throw new Error(initError.message);

      const { error: presentError } = await presentPaymentSheet();
      if (presentError) {
        if (presentError.code === 'Canceled') {
          Alert.alert(
            'Payment cancelled',
            'No charge was made. Your order details are still here — tap Pay again when you’re ready.'
          );
          await onUnpaid(order);
          return;
        }
        Alert.alert('Payment failed', presentError.message);
        await onUnpaid(order);
        return;
      }

      await onPaid(order);
    } catch (err: any) {
      Alert.alert('Payment failed', err?.message || 'Could not complete the payment.');
      if (order) await onUnpaid(order);
    } finally {
      setBusy(false);
    }
  }

  return (
    <TouchableOpacity
      onPress={handlePress}
      disabled={disabled || processing}
      activeOpacity={0.85}
      style={{
        width: '100%',
        paddingVertical: 16,
        borderRadius: 16,
        alignItems: 'center',
        justifyContent: 'center',
        height: 56,
        backgroundColor: colors.buttonBg,
        opacity: disabled || processing ? 0.42 : 1,
        marginTop: 8,
      }}
    >
      {processing ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <ActivityIndicator color={colors.buttonText} />
          <Text style={{ fontSize: 18, fontWeight: '700', color: colors.buttonText }}>
            Authorizing…
          </Text>
        </View>
      ) : (
        <Text style={{ fontSize: 18, fontWeight: '700', color: colors.buttonText }}>
          {label}
        </Text>
      )}
    </TouchableOpacity>
  );
}
