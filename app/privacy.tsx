import LegalScreen, { type LegalSectionData } from '@/components/LegalScreen';

const SECTIONS: LegalSectionData[] = [
  {
    heading: 'What we collect',
    body: 'Your school email address and name, which you provide when you sign up and verify. Your campus, from your school email domain. Your location, only while you are ordering or delivering. Your orders: the restaurant, the dropoff, the order screenshot, and the delivery PIN. Drop-off photos, taken to prove a delivery happened. Your payout details, if you deliver — those go to Stripe, our payments provider, not to Hoppr. Push notification tokens, so we can tell you when your order is accepted, picked up, or delivered.',
  },
  {
    heading: 'How we use it',
    body: 'To run the app: match orders with nearby Hoppers, show you restaurants and dorms near you, keep you updated on your order, pay Hoppers, and keep the app safe — for example, checking that accounts belong to real students.',
  },
  {
    heading: 'Location',
    body: 'Hoppr uses your location only while you are actively ordering or on a delivery. We use it to bias restaurant and dorm search results to places near you and to match orders with Hoppers on a nearby route. If location is off or unavailable, we fall back to your campus — worked out from your verified school email — and Purdue is the fallback when no campus is known. We do not track your location when you are not using the app.',
  },
  {
    heading: 'Payments',
    body: 'Payments are processed by Stripe. Your card details go to Stripe — Hoppr never sees or stores your full card number. If you deliver, Stripe Connect handles your bank details for payouts; Hoppr only stores your Stripe account ID and whether setup is complete.',
  },
  {
    heading: 'Photos',
    body: 'Drop-off photos are stored so the requester can see where their order was left. They are linked to the order and are not used for anything else.',
  },
  {
    heading: 'What we never do',
    body: 'We never sell your personal information. We never show ads. We never share your data with advertisers. We share data only with the services needed to run Hoppr — Supabase, which hosts our database, and Stripe, which handles payments — and only what they need to do their jobs.',
  },
  {
    heading: 'Push notifications',
    body: 'We send notifications about your orders — when a Hopper accepts, picks up, or delivers. You can turn them off in your profile under Notifications & Alerts, but you may miss order updates if you do.',
  },
  {
    heading: 'How long we keep data',
    body: 'We keep your account and order history while your account is active. Drop-off photos and order records are kept with the order so both sides have a record of what happened.',
  },
  {
    heading: 'Deleting your data',
    body: 'Delete your account any time from your profile: scroll to the bottom and tap Delete Account. That permanently deletes your profile, name and email, campus verification, and the chat messages you sent, and cancels any unpaid orders. Order records are kept for the other person without your name, and payment records may be kept briefly where the law or payment rules require it — for example, payment records held by Stripe. Paid orders are not refunded by deleting your account; cancel an active paid order first if you want a refund. If you need help, contact support from your profile (Help & Support) or text or call 513-331-4504.',
  },
  {
    heading: 'Children',
    body: 'Hoppr is for college students. It is not for children under 13, and we do not knowingly collect data from them.',
  },
  {
    heading: 'Changes and contact',
    body: 'If we change this policy in a meaningful way, we will let you know in the app. Questions about your data? Contact support from your profile (Help & Support) or text or call 513-331-4504.',
  },
];

export default function PrivacyScreen() {
  return (
    <LegalScreen
      title="Privacy Policy"
      intro="This policy explains what Hoppr collects, why, and what we never do with it. Short version: we collect what we need to run deliveries, we don\u2019t sell your data, and there are no ads."
      updated="December 29, 2026"
      sections={SECTIONS}
    />
  );
}
