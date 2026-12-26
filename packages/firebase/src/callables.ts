import { httpsCallable } from "firebase/functions";
import type { DisputeReason, ReferralStatus } from "@goshats/types";
import { functions } from "./config";

export interface WithdrawalResult {
  amountKobo: number;
  payoutId: string;
}

/**
 * Moves the rider's entire withdrawable balance to their saved bank account.
 *
 * The amount and the payee are both decided server-side from the caller's auth
 * token — nothing here is trusted. On failure the thrown error's `message` is
 * written for riders to read ("Add your bank account before withdrawing"), so
 * it can be surfaced directly.
 */
export async function requestWithdrawal(): Promise<WithdrawalResult> {
  const call = httpsCallable<unknown, WithdrawalResult>(
    functions,
    "requestWithdrawal"
  );
  const result = await call();
  return result.data;
}

/**
 * Deletes the signed-in account and everything personal in it. Refused, with a
 * message written for users, while a delivery or money is still in progress.
 */
export async function deleteMyAccount(): Promise<void> {
  await httpsCallable(functions, "deleteMyAccount")();
}

export interface SavePayoutDetailInput {
  accountNumber: string;
  bankCode: string;
  bankName: string;
}

/**
 * Saves a bank account for the signed-in rider. The number is verified and
 * encrypted server-side; the app never holds the encryption key. Error messages
 * are written for riders to read.
 */
export async function savePayoutDetail(
  input: SavePayoutDetailInput
): Promise<{ id: string }> {
  const call = httpsCallable<SavePayoutDetailInput, { id: string }>(
    functions,
    "savePayoutDetail"
  );
  const result = await call(input);
  return result.data;
}

export interface ReferralSummary {
  code: string;
  /** What the referrer earns per person. 0 means referrals are switched off. */
  rewardKobo: number;
  requiredTrips: number;
  windowDays: number | null;
  /** True while this account is new enough to enter somebody else's code. */
  canEnterCode: boolean;
  totalEarnedKobo: number;
  referrals: {
    id: string;
    name: string;
    status: ReferralStatus;
    completedTrips: number | null;
    rewardAmountKobo: number;
  }[];
}

/** The signed-in user's code and the people they referred. */
export async function getMyReferrals(): Promise<ReferralSummary> {
  const call = httpsCallable<unknown, ReferralSummary>(functions, "getMyReferrals");
  return (await call()).data;
}

/**
 * Records who referred the signed-in account. Error messages are written for
 * users to read.
 */
export async function applyReferralCode(code: string): Promise<void> {
  await httpsCallable(functions, "applyReferralCode")({ code });
}

export interface CallConnection {
  callId: string;
  /** LiveKit server. Always comes from the backend, never from the app. */
  url: string;
  token: string;
}

/** Rings the other person on an active delivery. Error messages are for users. */
export async function startCall(
  orderId: string
): Promise<CallConnection & { calleeId: string; calleeName: string }> {
  const call = httpsCallable<
    { orderId: string },
    CallConnection & { calleeId: string; calleeName: string }
  >(functions, "startCall");
  return (await call({ orderId })).data;
}

export async function joinCall(callId: string): Promise<CallConnection> {
  const call = httpsCallable<{ callId: string }, CallConnection>(functions, "joinCall");
  return (await call({ callId })).data;
}

export async function endCall(callId: string, unanswered = false): Promise<void> {
  await httpsCallable(functions, "endCall")({ callId, unanswered });
}

export async function registerCallDevice(input: {
  token: string;
  type?: "FCM" | "APNS_VOIP";
  remove?: boolean;
}): Promise<void> {
  await httpsCallable(functions, "registerCallDevice")(input);
}

/** Reports a problem with a delivery. Error messages are written for customers. */
export async function reportProblem(input: {
  orderId: string;
  reason: DisputeReason;
  description: string;
  photoUrl: string | null;
}): Promise<void> {
  await httpsCallable(functions, "reportProblem")(input);
}

export interface CardSave {
  /** Paystack's own page, which takes the card number. */
  url: string;
  reference: string;
  /** Where Paystack sends the customer when done, or when they cancel. */
  doneUrl: string;
  cancelUrl: string;
}

export async function startCardSave(): Promise<CardSave> {
  return (await httpsCallable<unknown, CardSave>(functions, "startCardSave")()).data;
}

/**
 * What to show when one of these fails. Our own messages are sentences; when
 * the server could not be reached Firebase only gives a code such as "internal".
 */
export function callableMessage(
  error: unknown,
  fallback = "Check your internet and try again."
): string {
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === "string" && message.trim().includes(" ") ? message : fallback;
}
