import { httpsCallable } from "firebase/functions";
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
