/**
 * GoShats Cloud Functions
 *
 * Modules:
 *   notifications   — Order status, chat, rating triggers
 *   payments        — Paystack webhook, card charges, refunds, rider payouts
 *   payout-details  — Saves rider bank accounts (encrypted server-side)
 *   referrals       — Referral codes and rewards, customers and riders
 *   calls           — In-app voice calls between customer and rider
 *   account         — Deletes an account when its owner asks
 *   problems        — Customers report a problem with a delivery
 *   card-save       — Opens Paystack's page to save a card
 *   rider-profile   — The part of a rider's account customers may see
 *   emails          — Receipts, refunds, payouts and other account emails
 *   daily-check     — Scheduled maintenance (09:00 WAT daily)
 *   rider-presence  — Hides and switches off riders whose phone went silent
 */

// Notification triggers
export {
  onOrderCreated,
  onOrderStatusChanged,
  onChatMessage,
  onRatingSubmitted,
} from "./notifications";

// Payments & Payouts
export {
  paystackWebhook,
  chargeOnAccept,
  payoutOnDelivery,
  requestWithdrawal,
  refundCancelledOrder,
  reconcilePayments,
} from "./payments";

// Rider bank accounts
export { savePayoutDetail } from "./payout-details";

// Referrals
export { getMyReferrals, applyReferralCode } from "./referrals";

// In-app calls
export { registerCallDevice, startCall, joinCall, endCall, declineCall } from "./calls";

// Accounts
export { deleteMyAccount } from "./account";

// Reports about a delivery
export { reportProblem, onProblemAnswered } from "./problems";

// Saving a card
export { startCardSave } from "./card-save";

// Public rider profiles
export { mirrorRiderProfile } from "./rider-profile";

// Emails
export {
  emailNewCustomer,
  emailNewRider,
  emailBankAdded,
  emailOrderUpdates,
  emailPayoutSent,
  emailProblemReported,
} from "./emails";

// Scheduled maintenance
export { dailyCheck, cancelStaleOrdersCheck } from "./daily-check";

// Rider presence: who customers can see and book
export { mirrorRiderPresence, riderPresenceSweep } from "./rider-presence";
