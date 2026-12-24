import LegalScreen, { type LegalSectionData } from '@/components/LegalScreen';

const SECTIONS: LegalSectionData[] = [
  {
    heading: 'Who can use Hoppr',
    body: 'Hoppr is only for college students. To join, you need a verified school email address ending in .edu, and you need to complete the email verification step in the app. One person, one account. Keep the name and email on your account accurate.',
  },
  {
    heading: 'How orders work',
    body: 'You place an order by picking a restaurant and a dropoff spot on campus. Hoppr only delivers the food — you pay the restaurant separately for the food itself. When a Hopper accepts your order, they pick up your bag using the name on your order and the order screenshot you provide. When they arrive, you confirm the handoff with your PIN, or the Hopper leaves the bag at your dropoff and takes a photo as proof.',
  },
  {
    heading: 'Fees and tips',
    body: 'You pay a delivery fee at checkout. The exact fee is shown before you pay — it is currently $3.48 ($2.49 delivery fee + $0.99 platform fee). Tips are optional and can be added after your delivery is complete. Your Hopper receives the delivery fee and any tip, minus the platform fee.',
  },
  {
    heading: 'Cancellations and refunds',
    body: 'You can cancel an order before a Hopper accepts it and get a full refund of the delivery fee. Once a Hopper has accepted and is on the way, contact support and we will sort it out — if the order cannot be completed, you get your delivery fee back. Refunds go back to the payment method you used. If no Hopper accepts your order, reach out to support and we will refund the delivery fee.',
  },
  {
    heading: 'Hopper responsibilities',
    body: 'If you deliver for Hoppr, you agree to: pick up the order using the name on the order, deliver to the dropoff shown in the app, hand off with the requester\u2019s PIN or leave it at the dropoff with a photo as proof, and keep the food as you received it — don\u2019t open bags or take anything from them. If something goes wrong on a delivery, tell the requester in the app and contact support.',
  },
  {
    heading: 'No-shows and unattended drop-offs',
    body: 'If the requester isn\u2019t at the dropoff when you arrive, wait a few minutes and try to reach them in the app. If you still can\u2019t reach them, you can leave the order at the dropoff and take a photo showing where you left it — that photo is the proof of delivery. If there is nowhere safe to leave it, contact support instead of leaving it somewhere it could be taken or damaged.',
  },
  {
    heading: 'Prohibited items',
    body: 'Hoppr is for food and everyday campus deliveries only. You may not order or deliver alcohol, illegal items, age-restricted goods, or anything dangerous. If a Hopper is asked to pick up something on this list, they should decline the order and report it.',
  },
  {
    heading: 'Account misuse',
    body: 'Don\u2019t place fake orders, don\u2019t try to game refunds or payouts, and don\u2019t harass or threaten other students. Hoppr can suspend or remove accounts that break these terms or misuse the app. If your account is suspended, you can contact support to ask what happened.',
  },
  {
    heading: 'Trial and test payments',
    body: 'Hoppr is currently in a trial. Payments are processed in test mode for now, so no real money is charged while we test. Real charges will only begin when Hoppr publicly launches, and we will tell you before that happens. Features and fees may change during the trial, and we will update these terms when they do.',
  },
  {
    heading: 'Liability',
    body: 'Hoppr connects students who want food delivered with students willing to deliver it. We are not the restaurant, and we are not responsible for the food itself — its quality, how it is prepared, or allergens. If something goes wrong with a delivery, our responsibility is limited to the delivery fee you paid for that order. Nothing here removes your rights under the law.',
  },
  {
    heading: 'Changes and contact',
    body: 'We may update these terms as Hoppr grows. If we make a big change, we will let you know in the app. Questions or problems? Contact support from your profile (Help & Support) or text or call 513-331-4504.',
  },
];

export default function TermsScreen() {
  return (
    <LegalScreen
      title="Terms of Service"
      intro="These terms are the rules for using Hoppr. They are written in plain language on purpose. By creating an account and using the app, you agree to them."
      updated="December 23, 2026"
      sections={SECTIONS}
    />
  );
}
