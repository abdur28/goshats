import { httpsCallable } from "firebase/functions";
import type { ReferralStatus } from "@goshats/types";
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
