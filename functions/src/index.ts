/**
 * GoShats Cloud Functions
 *
 * Modules:
 *   notifications   — Order status, chat, rating triggers
 *   payments        — Paystack webhook, chargeCard callable
 *   payout-details  — Saves rider bank accounts (encrypted server-side)
 *   referrals       — Referral codes and rewards, customers and riders
 *   daily-check     — Scheduled maintenance (09:00 WAT daily)
 *   rider-presence  — RTDB → Firestore presence mirror
 */

// Notification triggers
export {
  onOrderCreated,
  onOrderStatusChanged,
  onChatMessage,
  onRatingSubmitted,
} from "./notifications";

// Payments & Payouts
export { paystackWebhook, chargeCard, chargeOnAccept, payoutOnDelivery, requestWithdrawal } from "./payments";

// Rider bank accounts
export { savePayoutDetail } from "./payout-details";

// Referrals
export { getMyReferrals, applyReferralCode } from "./referrals";

// Scheduled maintenance
export { dailyCheck, cancelStaleOrdersCheck } from "./daily-check";

// Rider presence mirror (RTDB → Firestore)
export { mirrorRiderPresence } from "./rider-presence";
