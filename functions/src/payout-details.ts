import axios from "axios";
import { logger } from "firebase-functions";
import { onCall, HttpsError } from "firebase-functions/v2/https";
import admin, { firestore } from "./admin";
import { encryptAccountNumber } from "./utils";

/**
 * The bank account a rider's money goes to: their primary one, or any account
 * if none is marked primary. Every payout path must use this so they agree.
 */
export async function getPayoutDestination(
  riderId: string
): Promise<admin.firestore.QueryDocumentSnapshot | null> {
  const details = firestore
    .collection("riders")
    .doc(riderId)
    .collection("payoutDetails");

  const primary = await details.where("isPrimary", "==", true).limit(1).get();
  if (!primary.empty) return primary.docs[0];

  const any = await details.limit(1).get();
  return any.empty ? null : any.docs[0];
}

/**
 * Saves a bank account for the calling rider.
 *
 * Encryption happens here, not in the app: the rider app used to encrypt with
 * an EXPO_PUBLIC_ key, which Expo inlines into the shipped bundle where anyone
 * can extract it.
 *
 * The account is resolved with Paystack again rather than trusting the name the
 * app displayed, so the stored accountName always belongs to the number.
 */
export const savePayoutDetail = onCall(
  {
    region: "us-central1",
    secrets: ["PAYSTACK_SECRET_KEY", "BANK_ENCRYPTION_KEY_V2"],
  },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "You must be logged in");
    }

    // Always the caller — never a rider id from the payload.
    const riderRef = firestore.collection("riders").doc(request.auth.uid);

    const { accountNumber, bankCode, bankName } = (request.data ?? {}) as Record<
      string,
      unknown
    >;
    if (typeof accountNumber !== "string" || !/^\d{10}$/.test(accountNumber)) {
      throw new HttpsError("invalid-argument", "Account number must be exactly 10 digits.");
    }
    if (typeof bankCode !== "string" || !/^[A-Za-z0-9-]{1,20}$/.test(bankCode)) {
      throw new HttpsError("invalid-argument", "Select a valid bank.");
    }
    if (typeof bankName !== "string" || !bankName.trim() || bankName.length > 100) {
      throw new HttpsError("invalid-argument", "Select a valid bank.");
    }

    const rider = await riderRef.get();
    if (!rider.exists) {
      throw new HttpsError("permission-denied", "Only riders can add a payout account.");
    }

    const PAYSTACK_SECRET = process.env.PAYSTACK_SECRET_KEY;
    if (!PAYSTACK_SECRET) {
      throw new HttpsError("failed-precondition", "Payouts are not configured");
    }

    let accountName: string;
    try {
      const resp = await axios.get("https://api.paystack.co/bank/resolve", {
        params: { account_number: accountNumber, bank_code: bankCode },
        headers: { Authorization: `Bearer ${PAYSTACK_SECRET}` },
        timeout: 15000,
      });
      accountName = resp.data?.data?.account_name;
    } catch (error: any) {
      const status = error.response?.status;
      // Log only status and message: the axios error carries the account
      // number (in the URL) and the Paystack key (in the headers).
      logger.warn("Bank account resolve failed", {
        riderId: request.auth.uid,
        status,
        message: error.response?.data?.message,
      });
      if (status === 400 || status === 404 || status === 422) {
        throw new HttpsError(
          "invalid-argument",
          "Could not verify this account. Check the details and try again."
        );
      }
      throw new HttpsError(
        "unavailable",
        "Bank verification is temporarily unavailable. Please try again later."
      );
    }
    if (!accountName) {
      throw new HttpsError("invalid-argument", "Could not verify this account.");
    }

    const encrypted = encryptAccountNumber(accountNumber);
    const detailsRef = riderRef.collection("payoutDetails");
    const newRef = detailsRef.doc();

    await firestore.runTransaction(async (tx) => {
      // The first account a rider adds is their primary one.
      const existing = await tx.get(detailsRef.limit(1));
      const now = admin.firestore.FieldValue.serverTimestamp();
      tx.set(newRef, {
        bankName: bankName.trim(),
        bankCode,
        accountNumber: encrypted,
        accountNumberLast4: accountNumber.slice(-4),
        accountName,
        isPrimary: existing.empty,
        paystackRecipientCode: null,
        createdAt: now,
        updatedAt: now,
      });
    });

    return { id: newRef.id };
  }
);
