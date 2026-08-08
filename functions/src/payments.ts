import * as crypto from "crypto";
import axios from "axios";
import { logger } from "firebase-functions";
import { onRequest, type Request } from "firebase-functions/v2/https";
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { onDocumentUpdated } from "firebase-functions/v2/firestore";
import admin, { firestore } from "./admin";
import { storeNotification, sendToExpo, getPushTokens, decryptAccountNumber } from "./utils";
import { storePaymentReceipt } from "./receipts";

// ── Paystack Webhook ────────────────────────────────────────────────────────

/**
 * HTTP POST endpoint for Paystack webhook events.
 * Verifies HMAC-SHA512 signature before processing.
 *
 * Events handled:
 *   - charge.success   → payment confirmed, save card if requested, update order
 *   - refund.processed  → update order payment status
 *   - transfer.success  → confirm rider payout
 */
export const paystackWebhook = onRequest(
  // `invoker: "public"` is required — Cloud Run otherwise rejects unauthenticated
  // callers with a 403 before this code ever runs, so Paystack could not deliver
  // anything. Setting it here (rather than via a gcloud IAM binding) keeps it
  // from being silently lost on the next deploy. Requests are still
  // authenticated: the HMAC signature check below is the real gate.
  //
  // `secrets` must be declared explicitly. Without it the CLI auto-binds
  // whichever version existed at first deploy and never re-resolves, so
  // rotating the key appears to work while the function keeps using the old
  // one — signatures then fail against every live event.
  { cors: false, invoker: "public", secrets: ["PAYSTACK_SECRET_KEY"] },
  async (req: Request, res) => {
    // Only accept POST
    if (req.method !== "POST") {
      res.status(405).send("Method Not Allowed");
      return;
    }

    const PAYSTACK_SECRET = process.env.PAYSTACK_SECRET_KEY;
    if (!PAYSTACK_SECRET) {
      logger.error("PAYSTACK_SECRET_KEY not configured");
      res.status(500).send("Server configuration error");
      return;
    }

    // ── Verify signature ──────────────────────────────────────────────────
    const signature = req.headers["x-paystack-signature"] as string;
    if (!signature) {
      logger.warn("Webhook received without signature");
      res.status(401).send("Unauthorized");
      return;
    }

    // Sign over the exact bytes Paystack sent. Re-serialising with
    // JSON.stringify only happens to match today; any difference in key order,
    // number formatting or unicode escaping rejects a genuine event.
    const rawBody: Buffer | string = (req as any).rawBody ?? JSON.stringify(req.body);
    const hash = crypto
      .createHmac("sha512", PAYSTACK_SECRET)
      .update(rawBody)
      .digest("hex");

    if (hash !== signature) {
      logger.warn("Invalid webhook signature");
      res.status(401).send("Unauthorized");
      return;
    }

    // ── Process event ─────────────────────────────────────────────────────
    const { event, data } = req.body;

    logger.info(`📩 Paystack webhook: ${event}`, {
      reference: data?.reference,
      amount: data?.amount,
    });

    try {
      switch (event) {
        case "charge.success":
          await handleChargeSuccess(data);
          break;
        case "refund.processed":
          await handleRefundProcessed(data);
          break;
        case "transfer.success":
          await handleTransferSuccess(data);
          break;
        case "transfer.failed":
        case "transfer.reversed":
          await handleTransferFailed(data);
          break;
        default:
          logger.info(`Unhandled Paystack event: ${event}`);
      }

      res.status(200).send("OK");
    } catch (error: any) {
      logger.error(`Error processing ${event}:`, error);
      // Return 500 so Paystack retries. Swallowing every failure as 200 meant a
      // transient Firestore error permanently lost the event — for
      // charge.success that is money taken and the order never marked paid,
      // with no retry and no alert. Handlers are idempotent, so a retry is safe.
      res.status(500).send("Processing failed");
    }
  }
);

// ── Exactly-once event processing ───────────────────────────────────
//
// Paystack redelivers webhooks, and this handler returns 500 on error so that
// it does. "Query for an existing receipt, then act" is a race: two concurrent
// deliveries both see nothing and both proceed. Claiming a deterministic
// document inside a transaction is atomic — the first delivery wins, the rest
// are no-ops.
async function claimEvent(key: string): Promise<boolean> {
  const ref = firestore.collection("processed_webhook_events").doc(key);
  try {
    return await firestore.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists) return false;
      tx.set(ref, {
        key,
        processedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      return true;
    });
  } catch (err: any) {
    logger.error("Could not claim webhook event", { key, error: err.message });
    // Fail closed: better to skip than to double-process money.
    return false;
  }
}

// ── Server-side fare authority ──────────────────────────────────────
//
// `fareAmountKobo` / `totalAmountKobo` are written by the customer app, so they
// are claims, not facts. payoutOnDelivery transfers `fareAmountKobo` to a
// rider's bank, which makes a trusted client-side fare a withdrawal primitive.
// Everything money-related recomputes from `settings/pricing` instead, using
// the same formula as apps/customer/lib/pricing.ts.

interface RecomputedFare {
  fareAmountKobo: number;
  bookingFeeKobo: number;
  totalAmountKobo: number;
  /** Percentage of the fare the rider keeps; the rest is commission. */
  riderSharePercent: number;
}

async function recomputeFare(
  order: Record<string, any>,
  extraStops: number
): Promise<RecomputedFare | null> {
  const settingsSnap = await firestore.collection("settings").doc("pricing").get();
  if (!settingsSnap.exists) {
    logger.error("settings/pricing missing — cannot verify fare");
    return null;
  }
  const s = settingsSnap.data() as Record<string, any>;

  const distanceMeters = Number(order.estimatedDistanceMeters ?? 0);
  const km = distanceMeters / 1000;
  const tier = order.riderTier as string;
  const tierMultiplier = Number(s.tierMultipliers?.[tier] ?? 1.0);
  const surgeMultiplier = Number(s.surgeMultiplier ?? 1.0);

  let fare =
    Number(s.baseFareKobo ?? 0) +
    Math.ceil(km) * Number(s.perKmRateKobo ?? 0) +
    extraStops * Number(s.perStopFeeKobo ?? 0);

  fare = Math.round(fare * tierMultiplier * surgeMultiplier);
  fare = Math.max(fare, Number(s.minimumFareKobo ?? 0));

  const bookingFeeKobo = Math.round(fare * (Number(s.bookingFeePercent ?? 0) / 100));

  // Defaults to 100 rather than a commission rate: if the setting is missing,
  // underpaying riders is the worse failure, and it shows up immediately.
  const rawShare = Number(s.riderSharePercent ?? 100);
  const riderSharePercent =
    Number.isFinite(rawShare) && rawShare >= 0 && rawShare <= 100 ? rawShare : 100;

  return {
    fareAmountKobo: fare,
    bookingFeeKobo,
    totalAmountKobo: fare + bookingFeeKobo,
    riderSharePercent,
  };
}

/**
 * Re-derives the discounts an order is actually entitled to.
 *
 * `promoDiscountKobo` and `referralCreditsAppliedKobo` are written by the
 * customer app at booking, and the order *create* rule only pins customerId,
 * status and paymentStatus — every money field is client-writable at creation.
 * Both values were then subtracted from the charge as-is, so an order created
 * with `promoDiscountKobo: 99999999` was charged nothing and marked paid, while
 * the rider was still paid out of the platform balance.
 *
 * Everything here is recomputed from server-owned data: the promo document's
 * own terms, and the customer's actual credit balance.
 */
async function resolveDiscounts(
  order: Record<string, any>,
  subtotalKobo: number
): Promise<{ promoDiscountKobo: number; creditsAppliedKobo: number }> {
  const customerId = order.customerId as string | undefined;

  // ── Referral credits: never more than the customer holds ────────────────
  let creditsAppliedKobo = 0;
  const claimedCredits = Number(order.referralCreditsAppliedKobo ?? 0);
  if (customerId && Number.isFinite(claimedCredits) && claimedCredits > 0) {
    const userSnap = await firestore.collection("users").doc(customerId).get();
    const balance = Number(userSnap.data()?.referralCredits ?? 0);
    // The app caps credits at 50% of subtotal; enforce that here too.
    creditsAppliedKobo = Math.max(
      0,
      Math.min(claimedCredits, balance, Math.floor(subtotalKobo / 2))
    );
  }

  // ── Promo: recomputed from the promo document, not the order ────────────
  let promoDiscountKobo = 0;
  const promoCode = order.promoCode as string | undefined;
  if (promoCode) {
    const promoSnap = await firestore.collection("promoCodes").doc(promoCode).get();
    const promo = promoSnap.data();

    const expiresAt = promo?.expiresAt?.toMillis?.() ?? 0;
    const usable =
      promoSnap.exists &&
      promo?.isActive === true &&
      (expiresAt === 0 || expiresAt > Date.now()) &&
      subtotalKobo >= Number(promo?.minOrderKobo ?? 0) &&
      (Number(promo?.usageLimit ?? 0) === 0 ||
        Number(promo?.usedCount ?? 0) < Number(promo?.usageLimit ?? 0));

    if (usable) {
      const value = Number(promo?.discountValueKobo ?? 0);
      const raw =
        promo?.discountType === "percentage"
          ? Math.round((subtotalKobo * value) / 100)
          : value;
      const cap = Number(promo?.maxDiscountKobo ?? 0);
      promoDiscountKobo = Math.max(0, Math.min(raw, cap > 0 ? cap : raw, subtotalKobo));
    } else {
      logger.warn("Promo on order is not usable — ignoring its discount", {
        promoCode,
        orderId: order.id ?? null,
      });
    }
  }

  return { promoDiscountKobo, creditsAppliedKobo };
}

/** Number of stops beyond the first, used by the fare formula. */
async function countExtraStops(orderId: string): Promise<number> {
  const stops = await firestore
    .collection("orders")
    .doc(orderId)
    .collection("stops")
    .get();
  return Math.max(0, stops.size - 1);
}

// ── Handle charge.success ────────────────────────────────────────────

/**
 * What settings/payments and the booking summary charge to tokenise a card.
 * The amount is credited straight back to the customer's wallet, so it has to
 * be pinned server-side rather than taken from the charge — see the guard in
 * handleChargeSuccess.
 */
const TOKENIZATION_AMOUNT_KOBO = 5000;

/**
 * Paystack serialises every metadata value to a string on the round trip, so a
 * boolean sent as `true` arrives back as "true". A strict `=== true` check
 * silently never matches — normalise before testing.
 */
function metaFlag(value: unknown): boolean {
  return value === true || value === "true";
}

/**
 * Paystack reports `card_type` as free text — "mastercard debit", "visa card" —
 * but PaymentMethod.type is a small union the customer app switches on to pick
 * a card style. Storing the raw value satisfied the compiler and then rendered
 * `undefined` at runtime, crashing the payments screen. Normalise on write so
 * the stored value actually honours the contract.
 */
function normaliseCardType(
  authorization: Record<string, any>
): "mastercard" | "visa" | "verve" | "unknown" {
  const raw = `${authorization.brand ?? ""} ${authorization.card_type ?? ""}`.toLowerCase();
  if (raw.includes("master")) return "mastercard";
  if (raw.includes("visa")) return "visa";
  if (raw.includes("verve")) return "verve";
  return "unknown";
}

/**
 * Spends a customer's referral credits for an order, clamped to what they
 * actually hold.
 *
 * The amount was fixed at booking time against the balance as it was then, so a
 * bare decrement can drive the balance negative if anything else spent the
 * credits in between — and a negative balance reads as debt the customer never
 * incurred.
 */
async function spendReferralCredits(
  userId: string,
  requestedKobo: number,
  orderId: string
): Promise<void> {
  if (!userId || !Number.isFinite(requestedKobo) || requestedKobo <= 0) return;

  const spent = await firestore.runTransaction(async (tx) => {
    const ref = firestore.collection("users").doc(userId);
    const snap = await tx.get(ref);
    const available = Number(snap.data()?.referralCredits ?? 0);
    const amount = Math.min(available, requestedKobo);
    if (amount <= 0) return 0;

    tx.update(ref, {
      referralCredits: admin.firestore.FieldValue.increment(-amount),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return amount;
  });

  if (spent > 0) {
    logger.info("💸 Referral credits spent", { userId, orderId, spent, requestedKobo });
  } else {
    logger.warn("Referral credits could not be spent — balance was empty", {
      userId,
      orderId,
      requestedKobo,
    });
  }
}

async function handleChargeSuccess(data: Record<string, any>): Promise<void> {
  const reference = data.reference as string;
  const metadata = data.metadata || {};
  const authorization = data.authorization || {};
  const amountKobo = data.amount as number;
  const userId = metadata.userId as string | undefined;

  // ── Idempotency ───────────────────────────────────────────────────────
  // Atomic claim rather than the previous query-for-a-receipt check, which two
  // concurrent deliveries could both pass — double-crediting referral credits
  // and double-incrementing promo usage.
  if (!(await claimEvent(`charge.success:${reference}`))) {
    logger.info("Duplicate charge.success ignored", { reference });
    return;
  }

  // ── Card tokenization flow (₦50 from settings/payments) ──────────────
  if (metaFlag(metadata.tokenization) && userId) {
    // Both the amount and metadata.userId originate on the client, so neither
    // can be trusted here. Unguarded, a ₦1 charge flagged as a tokenization
    // would mint ₦50 of credit on every repeat, and any uid could be named as
    // the beneficiary. Validate both against what Paystack itself reports.
    if (amountKobo !== TOKENIZATION_AMOUNT_KOBO) {
      logger.error("Tokenization amount mismatch — refusing to credit", {
        reference,
        userId,
        amountKobo,
        expected: TOKENIZATION_AMOUNT_KOBO,
      });
      return;
    }

    const userSnap = await firestore.collection("users").doc(userId).get();
    const chargedEmail = String(data.customer?.email ?? "").toLowerCase();
    const ownerEmail = String(userSnap.data()?.email ?? "").toLowerCase();

    if (!userSnap.exists || !chargedEmail || ownerEmail !== chargedEmail) {
      logger.error("Tokenization userId does not own the charged email — refusing", {
        reference,
        userId,
      });
      return;
    }

    logger.info("🔐 Card tokenization charge", { userId, reference });

    // Save the card to user's paymentMethods subcollection
    if (authorization.reusable && authorization.authorization_code) {
      await savePaymentMethod(userId, authorization);
    }

    // Credit the tokenization charge back to the user's wallet. Uses the
    // amount Paystack reported, which the guard above pins to ₦50.
    await firestore
      .collection("users")
      .doc(userId)
      .update({
        referralCredits: admin.firestore.FieldValue.increment(amountKobo),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

    // Notify user
    const notifId = `card_saved_${reference}`;
    await storeNotification("users", userId, {
      id: notifId,
      title: "Card Saved Successfully 💳",
      body: "Your card has been saved. ₦50 has been credited to your wallet!",
      type: "system",
      data: { screen: "payments" },
    });

    const tokens = await getPushTokens("users", userId);
    if (tokens.length > 0) {
      await sendToExpo(
        tokens,
        "Card Saved Successfully 💳",
        "Your card has been saved. ₦50 has been credited to your wallet!",
        { screen: "payments", type: "system" }
      );
    }

    // Store tokenization receipt
    await storePaymentReceipt(userId, data, "tokenization", {
      userId,
      cardLast4: authorization.last4,
      creditedToWallet: true,
      creditAmount: amountKobo,
    });

    logger.info("✅ Card saved + ₦50 credited", { userId });
    return;
  }

  // ── Order payment flow ────────────────────────────────────────────────
  const orderId = metadata.orderId as string | undefined;

  if (orderId && userId) {
    logger.info("💰 Order payment confirmed", { orderId, reference, amountKobo });

    // ── Verify the payment actually covers the order ──────────────────────
    // Previously any successful charge carrying metadata.orderId marked that
    // order paid, so a ₦1 charge with a forged orderId bought any order.
    const orderSnap = await firestore.collection("orders").doc(orderId).get();
    if (!orderSnap.exists) {
      logger.error("Payment references a non-existent order", { orderId, reference });
      return;
    }

    const order = orderSnap.data() as Record<string, any>;

    if (order.customerId !== userId) {
      logger.error("Payment userId does not own this order — refusing", {
        orderId,
        reference,
        paidBy: userId,
        orderOwner: order.customerId,
      });
      return;
    }

    // Recompute from settings/pricing rather than trusting the order's own
    // totalAmountKobo, which the customer app wrote.
    const extraStops = await countExtraStops(orderId);
    const authoritative = await recomputeFare(order, extraStops);

    if (!authoritative) {
      logger.error("Cannot verify fare — refusing to mark paid", { orderId, reference });
      return;
    }

    // Legitimate reductions the server can account for.
    // Re-derived from the promo document and the customer's real balance —
    // the order's own values are client-written and were trusted here.
    const { promoDiscountKobo, creditsAppliedKobo } = await resolveDiscounts(
      { ...order, id: orderId },
      authoritative.totalAmountKobo
    );
    const expectedKobo = Math.max(
      0,
      authoritative.totalAmountKobo - promoDiscountKobo - creditsAppliedKobo
    );

    // Allow ₦1 of rounding slack, nothing more.
    if (amountKobo + 100 < expectedKobo) {
      logger.error("Underpayment — order NOT marked paid", {
        orderId,
        reference,
        paidKobo: amountKobo,
        expectedKobo,
        claimedTotalKobo: order.totalAmountKobo,
        recomputedTotalKobo: authoritative.totalAmountKobo,
      });
      return;
    }

    if (Number(order.totalAmountKobo ?? 0) !== authoritative.totalAmountKobo) {
      logger.warn("Client-claimed total differs from server fare", {
        orderId,
        claimed: order.totalAmountKobo,
        recomputed: authoritative.totalAmountKobo,
      });
    }

    // Update order payment status
    await firestore
      .collection("orders")
      .doc(orderId)
      .update({
        paymentStatus: "paid",
        "payment.paystackReference": reference,
        "payment.amount": amountKobo,
        "payment.channel": data.channel || "card",
        "payment.paidAt": admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

    // Save card if user opted in
    if (
      metaFlag(metadata.saveCard) &&
      authorization.reusable &&
      authorization.authorization_code
    ) {
      await savePaymentMethod(userId, authorization);
      logger.info("💳 Card saved from order payment", { userId });
    }

    // Handle promo code usage
    // Stringified metadata again: an absent promo is sent as null and can come
    // back as the literal "null", which is truthy and would aim an update at
    // promoCodes/null on every promo-less order.
    const rawPromo = metadata.promoCode;
    const promoCode =
      typeof rawPromo === "string" &&
      rawPromo !== "" &&
      rawPromo !== "null" &&
      rawPromo !== "undefined"
        ? rawPromo
        : undefined;

    if (promoCode) {
      try {
        // Increment usage count
        await firestore
          .collection("promoCodes")
          .doc(promoCode)
          .update({
            usedCount: admin.firestore.FieldValue.increment(1),
          });

        // Record user usage
        await firestore
          .collection("promoCodes")
          .doc(promoCode)
          .collection("usages")
          .doc(userId)
          .set(
            {
              usedAt: admin.firestore.FieldValue.serverTimestamp(),
              orderId,
            },
            { merge: true }
          );

        logger.info("🎟️ Promo usage recorded", { promoCode, userId });
      } catch (error) {
        logger.error("Error recording promo usage:", error);
      }
    }

    // Handle referral credits deduction (already deducted from totalAmountKobo on client)
    // Also arrives as a string. Coerce explicitly and reject anything that
    // isn't a finite positive number — an increment(NaN) would corrupt the
    // customer's credit balance outright.
    const referralCreditsApplied = Number(metadata.referralCreditsAppliedKobo ?? 0);
    await spendReferralCredits(userId, referralCreditsApplied, orderId);

    // Store payment receipt
    await storePaymentReceipt(orderId, data, "order", {
      userId,
      orderId,
      promoCode: promoCode || null,
      referralCreditsApplied: referralCreditsApplied || 0,
    });

    logger.info("✅ Order payment processed", { orderId, reference });
  }
}

// ── Handle refund.processed ──────────────────────────────────────────

async function handleRefundProcessed(data: Record<string, any>): Promise<void> {
  const { reference, amount, transaction_reference, refund_reference, status } =
    data;

  if (status !== "processed") {
    logger.info("Refund not processed", { status });
    return;
  }

  const refundAmountNaira = amount / 100;

  // Redelivery would otherwise re-notify the customer and write a duplicate
  // refund receipt.
  if (!(await claimEvent(`refund.processed:${refund_reference || transaction_reference}`))) {
    logger.info("Duplicate refund.processed ignored", { refund_reference });
    return;
  }

  logger.info(`💰 Refund processed: ₦${refundAmountNaira.toLocaleString()}`, {
    refundReference: refund_reference,
    transactionReference: transaction_reference,
  });

  // Find order by original payment reference
  const ordersSnapshot = await firestore
    .collection("orders")
    .where("payment.paystackReference", "==", transaction_reference)
    .limit(1)
    .get();

  if (ordersSnapshot.empty) {
    logger.warn("No order found for refund", { transaction_reference });
    return;
  }

  const orderDoc = ordersSnapshot.docs[0];
  const orderData = orderDoc.data();

  // Update order
  await firestore
    .collection("orders")
    .doc(orderDoc.id)
    .update({
      paymentStatus: "refunded",
      "payment.refundReference": refund_reference,
      "payment.refundAmount": amount,
      "payment.refundedAt": admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

  // Notify customer
  const customerId = orderData.customerId as string;
  const notifId = `refund_${orderDoc.id}_${Date.now()}`;

  await storeNotification("users", customerId, {
    id: notifId,
    title: "Refund Processed 💸",
    body: `₦${refundAmountNaira.toLocaleString()} has been refunded to your account.`,
    type: "order_update",
    data: { orderId: orderDoc.id, screen: "orders" },
  });

  const tokens = await getPushTokens("users", customerId);
  if (tokens.length > 0) {
    await sendToExpo(
      tokens,
      "Refund Processed 💸",
      `₦${refundAmountNaira.toLocaleString()} has been refunded to your account.`,
      { orderId: orderDoc.id, screen: "orders", type: "order_update" }
    );
  }

  // Store refund receipt
  await storePaymentReceipt(orderDoc.id, data, "refund", {
    userId: customerId,
    originalReference: transaction_reference,
    refundReference: refund_reference,
  });

  logger.info("✅ Refund processed for order", { orderId: orderDoc.id });
}

// ── Handle transfer.success (Rider Payout) ───────────────────────────

async function handleTransferSuccess(data: Record<string, any>): Promise<void> {
  const { reference, amount, recipient, transfer_code, status } = data;

  if (status !== "success") {
    logger.info("Transfer not successful", { status });
    return;
  }

  const transferAmountNaira = amount / 100;

  logger.info(
    `✅ Transfer successful: ₦${transferAmountNaira.toLocaleString()}`,
    { recipient: recipient?.name, transferCode: transfer_code, reference }
  );

  // Find payout record by reference
  const payoutSnapshot = await firestore
    .collection("rider_payouts")
    .where("paystackReference", "==", reference)
    .limit(1)
    .get();

  if (payoutSnapshot.empty) {
    logger.warn("No payout record found for transfer", { reference });
    return;
  }

  const payoutDoc = payoutSnapshot.docs[0];
  const payoutData = payoutDoc.data();
  const riderId = payoutData.riderId as string;

  // ── Idempotency ───────────────────────────────────────────────────────
  // Paystack redelivers webhooks (and the handler now returns 500 on error so
  // that it does). Without this guard a redelivered transfer.success moved the
  // wallet twice: processingPayoutsKobo negative, completedPayoutsKobo inflated.
  // The status flip and the wallet move happen together in a transaction so the
  // two can never diverge.
  const alreadyDone = await firestore.runTransaction(async (tx) => {
    const fresh = await tx.get(payoutDoc.ref);
    if (!fresh.exists) return true;
    if (fresh.data()!.status === "completed") return true;

    tx.update(payoutDoc.ref, {
      status: "completed",
      completedAt: admin.firestore.FieldValue.serverTimestamp(),
      transferCode: transfer_code,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    if (riderId) {
      tx.update(firestore.collection("riders").doc(riderId), {
        processingPayoutsKobo: admin.firestore.FieldValue.increment(-amount),
        completedPayoutsKobo: admin.firestore.FieldValue.increment(amount),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }
    return false;
  });

  if (alreadyDone) {
    logger.info("Duplicate transfer.success ignored", { payoutId: payoutDoc.id, reference });
    return;
  }

  if (riderId) {

    // Notify rider
    const notifId = `payout_${payoutDoc.id}`;

    await storeNotification("riders", riderId, {
      id: notifId,
      title: "Payout Completed! 💰",
      body: `₦${transferAmountNaira.toLocaleString()} has been transferred to your bank account.`,
      type: "order_update",
      data: { screen: "earnings" },
    });

    const tokens = await getPushTokens("riders", riderId);
    if (tokens.length > 0) {
      await sendToExpo(
        tokens,
        "Payout Completed! 💰",
        `₦${transferAmountNaira.toLocaleString()} has been transferred to your bank account.`,
        { screen: "earnings", type: "order_update" }
      );
    }
  }

  // Store transfer receipt
  await storePaymentReceipt(payoutDoc.id, data, "transfer", {
    userId: riderId,
    payoutId: payoutDoc.id,
    orderId: payoutData.orderId,
    recipientName: recipient?.name,
  });

  logger.info("✅ Transfer processed for payout", { payoutId: payoutDoc.id });
}

// ── Handle transfer.failed / transfer.reversed ────────────────────────────

async function handleTransferFailed(data: Record<string, any>): Promise<void> {
  const { reference, amount, reason } = data;
  const transferAmountNaira = amount / 100;

  logger.warn(`❌ Transfer failed/reversed: ₦${transferAmountNaira.toLocaleString()}`, { 
    reference, 
    reason 
  });

  const payoutSnapshot = await firestore
    .collection("rider_payouts")
    .where("paystackReference", "==", reference)
    .limit(1)
    .get();

  if (payoutSnapshot.empty) return;

  const payoutDoc = payoutSnapshot.docs[0];
  const payoutData = payoutDoc.data();
  const riderId = payoutData.riderId as string;

  // ── Idempotency ───────────────────────────────────────────────────────
  // This is the dangerous one: the revert CREDITS withdrawableBalanceKobo, so a
  // redelivered transfer.failed (Paystack retries, and the webhook now returns
  // 500 to invite that) handed the rider the money a second time. Status flip
  // and wallet revert are transactional so they cannot diverge.
  const alreadyFailed = await firestore.runTransaction(async (tx) => {
    const fresh = await tx.get(payoutDoc.ref);
    if (!fresh.exists) return true;
    if (fresh.data()!.status === "failed") return true;

    tx.update(payoutDoc.ref, {
      status: "failed",
      failureReason: reason || "Unknown error",
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    if (riderId) {
      tx.update(firestore.collection("riders").doc(riderId), {
        processingPayoutsKobo: admin.firestore.FieldValue.increment(-amount),
        withdrawableBalanceKobo: admin.firestore.FieldValue.increment(amount),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }
    return false;
  });

  if (alreadyFailed) {
    logger.info("Duplicate transfer.failed ignored", { payoutId: payoutDoc.id, reference });
    return;
  }

  // Revert earnings: from processing back to withdrawable
  if (riderId) {
    // Notify Rider
    const notifId = `payout_failed_${payoutDoc.id}`;
    await storeNotification("riders", riderId, {
      id: notifId,
      title: "Payout Failed ⚠️",
      body: "Your recent payout failed. The funds have been returned to your wallet. You can withdraw manually.",
      type: "system",
      data: { screen: "earnings" },
    });
    
    const tokens = await getPushTokens("riders", riderId);
    if (tokens.length > 0) {
      await sendToExpo(
        tokens,
        "Payout Failed ⚠️",
        "Your recent payout failed. The funds have been returned to your wallet.",
        { screen: "earnings", type: "system" }
      );
    }
  }
}

// ── Save Payment Method ─────────────────────────────────────────────────────

async function savePaymentMethod(
  userId: string,
  authorization: Record<string, any>
): Promise<void> {
  try {
    const signature = authorization.signature as string;

    // Check if card with same signature already exists (prevent duplicates).
    // This queried `signature`, but the document below writes
    // `paystackSignature` — the filter matched nothing and every save of the
    // same card added another document.
    const existing = await firestore
      .collection("users")
      .doc(userId)
      .collection("paymentMethods")
      .where("paystackSignature", "==", signature)
      .limit(1)
      .get();

    if (!existing.empty) {
      logger.info("Card already saved", { userId, signature });
      return;
    }

    // Count existing methods to set isPrimary for first card
    const methodsSnap = await firestore
      .collection("users")
      .doc(userId)
      .collection("paymentMethods")
      .get();

    const isFirst = methodsSnap.empty;

    await firestore
      .collection("users")
      .doc(userId)
      .collection("paymentMethods")
      .add({
        // Field names must match the PaymentMethod contract in
        // @goshats/types (user.ts). This wrote `authorizationCode` /
        // `signature` / `bin` while the type and every client read
        // `paystackAuthorizationCode` / `paystackSignature` / `paystackBin`,
        // so a saved card charged as `undefined` and always failed.
        paystackAuthorizationCode: authorization.authorization_code,
        paystackSignature: authorization.signature || "",
        paystackBin: authorization.bin || "",
        last4: authorization.last4 || "",
        bank: authorization.bank || "",
        type: normaliseCardType(authorization),
        expiryMonth: Number(authorization.exp_month) || 0,
        expiryYear: Number(authorization.exp_year) || 0,
        cardholderName: authorization.account_name || "",
        brand: authorization.brand || "",
        reusable: authorization.reusable || false,
        isPrimary: isFirst,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });

    logger.info("💳 Payment method saved", {
      userId,
      last4: authorization.last4,
      isPrimary: isFirst,
    });
  } catch (error) {
    logger.error("Error saving payment method:", error);
  }
}

// ── chargeCard Callable ─────────────────────────────────────────────────────

/**
 * Callable function to charge a saved card via Paystack authorization code.
 * Replaces the Expo API route /api/paystack-charge-authorization.
 */
export const chargeCard = onCall(
  { secrets: ["PAYSTACK_SECRET_KEY"] },
  async (request) => {
  // Verify authenticated
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "You must be logged in");
  }

  const { authorizationCode, email, amount, reference } = request.data;

  if (!authorizationCode || !email || !amount || !reference) {
    throw new HttpsError(
      "invalid-argument",
      "Missing required fields: authorizationCode, email, amount, reference"
    );
  }

  const uid = request.auth.uid;
  const orderId = request.data.metadata?.orderId as string | undefined;

  // ── The saved card must belong to the caller ──────────────────────────────
  // authorizationCode was taken straight from the request, so nothing stopped a
  // caller charging a card that was not theirs.
  const ownsCard = await firestore
    .collection("users")
    .doc(uid)
    .collection("paymentMethods")
    .where("authorizationCode", "==", authorizationCode)
    .limit(1)
    .get();

  if (ownsCard.empty) {
    logger.error("chargeCard called with an authorization the caller does not own", { uid });
    throw new HttpsError("permission-denied", "That payment method is not yours");
  }

  // ── The amount must match the server-computed order total ────────────────
  // `amount` and `metadata` were forwarded verbatim, so a caller could charge
  // ₦1 with metadata.orderId set and have the webhook mark that order paid.
  if (!orderId) {
    throw new HttpsError("invalid-argument", "metadata.orderId is required");
  }

  const orderSnap = await firestore.collection("orders").doc(orderId).get();
  if (!orderSnap.exists) {
    throw new HttpsError("not-found", "Order not found");
  }

  const order = orderSnap.data() as Record<string, any>;
  if (order.customerId !== uid) {
    throw new HttpsError("permission-denied", "That order is not yours");
  }

  const extraStops = await countExtraStops(orderId);
  const authoritative = await recomputeFare(order, extraStops);
  if (!authoritative) {
    throw new HttpsError("internal", "Could not price this order");
  }

  const expectedKobo = Math.max(
    0,
    authoritative.totalAmountKobo -
      Number(order.promoDiscountKobo ?? 0) -
      Number(order.referralCreditsAppliedKobo ?? 0)
  );

  if (Number(amount) + 100 < expectedKobo) {
    logger.error("chargeCard underpayment attempt", {
      uid, orderId, requested: amount, expectedKobo,
    });
    throw new HttpsError("invalid-argument", "Amount does not cover this order");
  }

  const PAYSTACK_SECRET = process.env.PAYSTACK_SECRET_KEY;
  if (!PAYSTACK_SECRET) {
    throw new HttpsError("internal", "Payment service not configured");
  }

  try {
    const response = await axios.post(
      "https://api.paystack.co/transaction/charge_authorization",
      {
        authorization_code: authorizationCode,
        email,
        amount,
        reference,
        // Server-owned metadata. Forwarding the client's map let a caller set
        // `userId` to someone else, or inflate `referralCreditsAppliedKobo`
        // (which the webhook deducts from the wallet) without ever holding
        // those credits. Only `saveCard` is a genuine user preference.
        metadata: {
          orderId,
          userId: uid,
          promoCode: order.promoCode ?? null,
          referralCreditsAppliedKobo: Number(order.referralCreditsAppliedKobo ?? 0),
          saveCard: request.data.metadata?.saveCard === true,
        },
      },
      {
        headers: {
          Authorization: `Bearer ${PAYSTACK_SECRET}`,
          "Content-Type": "application/json",
        },
      }
    );

    const tx = response.data.data;

    return {
      status: true,
      data: {
        reference: tx.reference,
        status: tx.status,
        amount: tx.amount,
      },
    };
  } catch (error: any) {
    logger.error("Error charging card:", error.response?.data || error.message);
    throw new HttpsError(
      "internal",
      error.response?.data?.message || "Charge failed"
    );
  }
  }
);

// ── Charge On Accept ────────────────────────────────────────────────────────

/**
 * Charges the customer's saved card the moment a rider accepts.
 *
 * Payment used to happen at booking, which meant a customer could pay and then
 * have the order auto-cancelled 30 minutes later because no rider ever showed
 * up — money taken for a service that was never committed to. Nothing is
 * charged until a rider has actually accepted.
 *
 * Runs server-side so a modified client cannot skip it, prices from
 * settings/pricing rather than the order's own claim, and is idempotent.
 */
export const chargeOnAccept = onDocumentUpdated(
  // Pinned to match payoutOnDelivery — both trigger on orders/{orderId}, and
  // leaving the region implicit put this one in europe-west1, adding a
  // cross-region hop on the latency-critical charge path.
  {
    document: "orders/{orderId}",
    region: "us-central1",
    secrets: ["PAYSTACK_SECRET_KEY"],
  },
  async (event) => {
    const before = event.data?.before?.data();
    const after = event.data?.after?.data();
    if (!before || !after) return;

    const orderId = event.params.orderId;
    const orderRef = firestore.collection("orders").doc(orderId);

    const justAccepted = before.status !== "accepted" && after.status === "accepted";

    // The customer picked a different card (or switched to cash) to recover
    // from a decline.
    const retryingAfterFailure =
      after.paymentStatus === "failed" &&
      (before.paymentMethod !== after.paymentMethod ||
        before.paymentMethodId !== after.paymentMethodId);

    if (!justAccepted && !retryingAfterFailure) return;

    // Cash is collected by the rider on delivery. If the customer fell back to
    // cash after a decline, clear the failed state so the job can proceed.
    if (after.paymentMethod !== "card") {
      if (after.paymentStatus === "failed") {
        await orderRef.update({
          paymentStatus: "pending",
          paymentFailureReason: null,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        logger.info(`Order ${orderId} switched to cash after a failed charge`);
      }
      return;
    }

    // Already settled (or refunded) — nothing to do.
    if (after.paymentStatus !== "pending" && after.paymentStatus !== "failed") return;

    // Keyed so an accept and each subsequent retry are distinct attempts, while
    // a redelivered trigger for the same attempt is a no-op.
    const attemptKey = justAccepted
      ? `charge_on_accept:${orderId}`
      : `charge_retry:${orderId}:${after.paymentMethodId ?? "primary"}`;

    if (!(await claimEvent(attemptKey))) {
      logger.info("charge attempt already processed", { orderId, attemptKey });
      return;
    }

    const customerId = after.customerId as string;

    const fail = async (reason: string) => {
      // Keep the gateway's exact wording in the logs, but never show it to the
      // customer: Paystack returns things like "Denied by Fraud System", which
      // reads as an accusation and tells them nothing they can act on.
      logger.error(`Charge-on-accept failed for ${orderId}: ${reason}`);
      await orderRef.update({
        paymentStatus: "failed",
        paymentFailureReason: customerFacingDecline(reason),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      // Both sides must know: the customer has to fix it, and the rider must
      // not set off believing they are on a paid job.
      await storeNotification("users", customerId, {
        id: `payment_failed_${orderId}`,
        title: "Payment Failed",
        body: "We couldn't charge your card. Choose another card or pay with cash to continue.",
        type: "order_update",
        data: { orderId, screen: "orders" },
      });
      const custTokens = await getPushTokens("users", customerId);
      if (custTokens.length > 0) {
        await sendToExpo(
          custTokens,
          "Payment Failed",
          "We couldn't charge your card. Tap to choose another payment method.",
          { orderId, screen: "orders", type: "order_update" }
        );
      }

      const riderId = after.riderId as string | undefined;
      if (riderId) {
        await storeNotification("riders", riderId, {
          id: `payment_failed_${orderId}`,
          title: "Awaiting Payment",
          body: "The customer's card was declined. Wait for them to resolve it before setting off.",
          type: "order_update",
          data: { orderId, screen: "dashboard" },
        });
        const riderTokens = await getPushTokens("riders", riderId);
        if (riderTokens.length > 0) {
          await sendToExpo(
            riderTokens,
            "Awaiting Payment",
            "The customer's card was declined. Do not set off yet.",
            { orderId, screen: "dashboard", type: "order_update" }
          );
        }
      }
    };

    const PAYSTACK_SECRET = process.env.PAYSTACK_SECRET_KEY;
    if (!PAYSTACK_SECRET) {
      await fail("Payment service not configured");
      return;
    }

    try {
      // 1. Resolve the card the customer chose (fall back to their primary).
      const methods = firestore.collection("users").doc(customerId).collection("paymentMethods");
      let cardSnap = after.paymentMethodId
        ? await methods.doc(after.paymentMethodId as string).get()
        : null;

      if (!cardSnap?.exists) {
        const primary = await methods.where("isPrimary", "==", true).limit(1).get();
        cardSnap = primary.empty ? null : primary.docs[0];
      }

      const authorizationCode = cardSnap?.data()?.paystackAuthorizationCode as string | undefined;
      if (!authorizationCode) {
        await fail("No saved card available to charge");
        return;
      }

      // 2. Price from settings/pricing — never from the order's own numbers.
      const extraStops = await countExtraStops(orderId);
      const authoritative = await recomputeFare(after, extraStops);
      if (!authoritative) {
        await fail("Could not price this order");
        return;
      }

      // Discounts are re-derived server-side. The order's own values are
      // written by the customer app, and the order create rule does not
      // constrain money fields — trusting them here bought free deliveries.
      const { promoDiscountKobo, creditsAppliedKobo } = await resolveDiscounts(
        { ...after, id: orderId },
        authoritative.totalAmountKobo
      );

      const amountKobo = Math.max(
        0,
        authoritative.totalAmountKobo - promoDiscountKobo - creditsAppliedKobo
      );

      if (amountKobo <= 0) {
        // Genuinely covered by verified credits/promo — nothing to charge.
        logger.info(`Order ${orderId} fully covered by discounts`, {
          promoDiscountKobo,
          creditsAppliedKobo,
        });
        await orderRef.update({
          paymentStatus: "paid",
          "payment.amount": 0,
          "payment.paidAt": admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        // The credits still have to be spent, or they stay claimable forever.
        if (creditsAppliedKobo > 0 && (await claimEvent(`credits_spent:${orderId}`))) {
          await spendReferralCredits(customerId, creditsAppliedKobo, orderId);
        }
        return;
      }

      // 3. Charge. The charge.success webhook marks the order paid, records the
      //    receipt and applies promo/referral bookkeeping.
      const userDoc = await firestore.collection("users").doc(customerId).get();
      const email = (userDoc.data()?.email as string) || "";
      const reference = `acc_${orderId}_${event.id}`;

      const resp = await axios.post(
        "https://api.paystack.co/transaction/charge_authorization",
        {
          authorization_code: authorizationCode,
          email,
          amount: amountKobo,
          reference,
          metadata: {
            orderId,
            userId: customerId,
            promoCode: after.promoCode ?? null,
            // The verified figure, not the order's claim — this is what the
            // webhook deducts from the customer's balance.
            referralCreditsAppliedKobo: creditsAppliedKobo,
            saveCard: false,
          },
        },
        {
          headers: {
            Authorization: `Bearer ${PAYSTACK_SECRET}`,
            "Content-Type": "application/json",
          },
        }
      );

      const tx = resp.data?.data;
      if (tx?.status !== "success") {
        await fail(tx?.gateway_response || "Card was declined");
        return;
      }

      logger.info(`💳 Charged ₦${amountKobo / 100} on acceptance`, { orderId, reference });
    } catch (error: any) {
      await fail(
        error.response?.data?.message || error.message || "Card could not be charged"
      );
    }
  }
);

// ── Payout On Delivery ──────────────────────────────────────────────────────

/**
 * Fires when an order is updated. If the status changes to "delivered",
 * it immediately initiates a Paystack transfer to the rider's bank account.
 */
export const payoutOnDelivery = onDocumentUpdated(
  {
    document: "orders/{orderId}",
    region: "us-central1",
    // Needs the bank key too — decryptAccountNumber reads BANK_ENCRYPTION_KEY.
    secrets: ["PAYSTACK_SECRET_KEY", "BANK_ENCRYPTION_KEY"],
  },
  async (event) => {
    const before = event.data?.before?.data();
    const after = event.data?.after?.data();

    if (!before || !after) return;

    const orderId = event.params.orderId;
    const riderId = after.riderId as string | undefined;
    const paymentMethod = after.paymentMethod as string;

    // Tips disabled for MVP — only trigger on new delivery
    if (before.status === "delivered" || after.status !== "delivered") return;

    // Only pay out if the customer paid online (card or wallet).
    // If cash on delivery, the rider already collected the money.
    if (paymentMethod === "cash") {
      // Referral credits are spent in handleChargeSuccess, which a cash order
      // never reaches — no Paystack charge means no webhook. The customer got
      // the discount off their total and kept the balance, so the same credits
      // were spendable again on every subsequent cash order.
      const creditsKobo = Number(after.referralCreditsAppliedKobo ?? 0);
      const customerId = after.customerId as string | undefined;

      if (creditsKobo > 0 && customerId) {
        // Firestore triggers are at-least-once; without this a redelivery would
        // debit the customer twice for one order.
        if (await claimEvent(`credits_spent:${orderId}`)) {
          await spendReferralCredits(customerId, creditsKobo, orderId);
        }
      }

      logger.info(`Order ${orderId} was paid in cash. No Paystack payout needed.`);
      return;
    }

    if (!riderId) {
      logger.error(`Delivered order ${orderId} has no riderId.`);
      return;
    }

    // ── Guard 1: the customer must actually have paid ─────────────────────
    // Only paymentMethod was checked before, so an unpaid card order flipped to
    // "delivered" paid the rider out of the platform balance.
    if (after.paymentStatus !== "paid") {
      logger.error(`Order ${orderId} delivered but paymentStatus is ` +
        `"${after.paymentStatus}" — refusing payout`);
      return;
    }

    // ── Guard 2: idempotency ──────────────────────────────────────────────
    // Firestore triggers are at-least-once, and a redelivered event has
    // identical before/after, so the status guard above passes every time.
    // Without this, one delivery could pay the rider twice.
    const existingPayout = await firestore
      .collection("rider_payouts")
      .where("orderId", "==", orderId)
      .limit(1)
      .get();

    if (!existingPayout.empty) {
      logger.warn(`Payout already exists for order ${orderId} — skipping`, {
        payoutId: existingPayout.docs[0].id,
        status: existingPayout.docs[0].data().status,
      });
      return;
    }

    // ── Guard 3: never trust the order's own fare ─────────────────────────
    // fareAmountKobo is written by the customer app and both parties could
    // update it, so it was a direct "transfer me any amount" primitive.
    const extraStops = await countExtraStops(orderId);
    const authoritative = await recomputeFare(after, extraStops);

    if (!authoritative) {
      logger.error(`Cannot verify fare for order ${orderId} — refusing payout`);
      return;
    }

    // Pay from the server-computed fare, not the order's own number.
    // `Math.min(claimed, authoritative)` capped fraud in the right direction but
    // punished the rider for client bugs: an order written with fareAmountKobo
    // 0 charged the customer the full authoritative total (chargeOnAccept
    // prices itself) while paying the rider nothing. The customer is billed
    // from `authoritative`, so the rider must be paid from it too.
    const claimedFareKobo = (after.fareAmountKobo as number) || 0;
    const payableFareKobo = authoritative.fareAmountKobo;

    // The rider keeps riderSharePercent of the fare; the platform keeps the
    // remainder as commission, on top of the booking fee. This used to pay out
    // the whole fare while the rider app's FAQ promised an 85% share.
    const amountKobo = Math.round(
      (payableFareKobo * authoritative.riderSharePercent) / 100
    );

    // Either direction is worth knowing about: higher means someone inflated the
    // order, lower means the customer app wrote a fare it never computed.
    if (claimedFareKobo !== authoritative.fareAmountKobo) {
      logger.error("🚨 Order fare disagrees with server-computed fare", {
        orderId,
        riderId,
        claimedFareKobo,
        serverFareKobo: authoritative.fareAmountKobo,
        payingFromServer: true,
      });
    }

    if (amountKobo <= 0) return;

    const PAYSTACK_SECRET = process.env.PAYSTACK_SECRET_KEY;
    if (!PAYSTACK_SECRET) {
      logger.error("PAYSTACK_SECRET_KEY not configured for payouts");
      return;
    }

    // Track whether wallet was updated so the catch block can revert if needed
    let walletUpdated = false;

    try {
      // 1. Fetch rider's primary payout details
      let detailsSnap = await firestore
        .collection("riders")
        .doc(riderId)
        .collection("payoutDetails")
        .where("isPrimary", "==", true)
        .limit(1)
        .get();

      // Fallback: If no primary found, pick any available detail
      if (detailsSnap.empty) {
        detailsSnap = await firestore
          .collection("riders")
          .doc(riderId)
          .collection("payoutDetails")
          .limit(1)
          .get();
      }

      if (detailsSnap.empty) {
        // No payout details — credit wallet so rider can withdraw manually later
        logger.warn(`No payout details for rider ${riderId} — crediting wallet for manual withdrawal`);
        await firestore.collection("riders").doc(riderId).update({
          totalEarningsKobo: admin.firestore.FieldValue.increment(amountKobo),
          withdrawableBalanceKobo: admin.firestore.FieldValue.increment(amountKobo),
        });
        await firestore.collection("rider_payouts").doc().set({
          riderId,
          orderId,
          amountKobo,
          status: "pending_withdrawal",
          reason: "no_payout_details",
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        return;
      }

      const payoutDoc = detailsSnap.docs[0];
      const payoutData = payoutDoc.data();
      const encryptedAccount = payoutData.accountNumber as string;
      const bankCode = payoutData.bankCode as string;
      const accountName = payoutData.accountName as string;
      
      let recipientCode = payoutData.recipientCode as string | undefined;

      // 2. Decrypt account number
      const accountNumber = decryptAccountNumber(encryptedAccount);
      if (!accountNumber) throw new Error("Could not decrypt account number");

      // 3. Create or get Transfer Recipient via Paystack
      if (!recipientCode) {
        const recipientResp = await axios.post(
          "https://api.paystack.co/transferrecipient",
          {
            type: "nuban",
            name: accountName,
            account_number: accountNumber,
            bank_code: bankCode,
            currency: "NGN",
          },
          {
            headers: {
              Authorization: `Bearer ${PAYSTACK_SECRET}`,
              "Content-Type": "application/json",
            },
          }
        );
        recipientCode = recipientResp.data.data.recipient_code as string;
        
        // Save back for future use to avoid duplicating recipients
        await payoutDoc.ref.update({ recipientCode });
      }

      // 4. Update Rider Wallet (Pre-transfer)
      // Book the earning straight into `processing` in ONE write. The previous
      // version credited withdrawable and then moved it, which left the revert
      // path unable to know how far it had got — a failure between the two
      // writes drove withdrawableBalanceKobo negative.
      await firestore.collection("riders").doc(riderId).update({
        totalEarningsKobo: admin.firestore.FieldValue.increment(amountKobo),
        processingPayoutsKobo: admin.firestore.FieldValue.increment(amountKobo),
      });
      walletUpdated = true;

      // 5. Create local pending payout record
      const payoutRef = firestore.collection("rider_payouts").doc();
      await payoutRef.set({
        riderId,
        orderId,
        amountKobo,
        status: "processing",
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      // 6. Initiate Transfer
      const transferResp = await axios.post(
        "https://api.paystack.co/transfer",
        {
          source: "balance",
          amount: amountKobo, // Kobo
          recipient: recipientCode,
          reason: `GoShats Delivery Earning: Order ${orderId.substring(0, 8)}`,
          reference: payoutRef.id, // Let Paystack know our generated payout ID
        },
        {
          headers: {
            Authorization: `Bearer ${PAYSTACK_SECRET}`,
            "Content-Type": "application/json",
          },
        }
      );

      // 6. Update payout record with Paystack init data
      await payoutRef.update({
        paystackReference: transferResp.data.data.reference, // Same as our payout ID unless overridden
        transferCode: transferResp.data.data.transfer_code,
        status: "processing", // webhook will update to "completed" later
      });

      logger.info(`Initiated transfer of ₦${amountKobo / 100} to ${riderId}`, {
        transferCode: transferResp.data.data.transfer_code,
      });
      
    } catch (error: any) {
      logger.error("Error initiating payout:", error.response?.data || error.message);
      // Exactly mirrors the single write in step 4: the earning is undone and
      // the amount returned to withdrawable so the rider can still claim it
      // manually. (The old revert also decremented withdrawableBalanceKobo,
      // which step 4 no longer touches — that drove balances negative.)
      if (walletUpdated) {
        await firestore.collection("riders").doc(riderId as string).update({
          processingPayoutsKobo: admin.firestore.FieldValue.increment(-amountKobo),
          withdrawableBalanceKobo: admin.firestore.FieldValue.increment(amountKobo),
        }).catch((revertErr: any) => {
          logger.error(`CRITICAL: Failed to revert wallet for rider ${riderId} — manual fix needed`, revertErr);
        });
      }
    }
  }
);

// ── Rider Withdrawal ────────────────────────────────────────────────────────

/**
 * Turns a gateway decline into something a customer can act on.
 *
 * Paystack's responses are written for engineers: "Denied by Fraud System"
 * accuses the customer of something, and "Insufficient funds" is the only one
 * that reads sensibly as-is. The raw text stays in the logs and on the order's
 * audit trail; this is only what gets shown.
 */
function customerFacingDecline(raw: string): string {
  const r = (raw || "").toLowerCase();

  if (r.includes("insufficient")) {
    return "Your card didn't have enough funds. Try another card or pay with cash.";
  }
  if (r.includes("expired")) {
    return "Your card has expired. Add another card or pay with cash.";
  }
  if (r.includes("no saved card")) {
    return "You don't have a saved card. Add one or pay with cash.";
  }
  // Fraud/risk blocks, generic declines, and anything unrecognised all land
  // here — the customer's action is the same in every case.
  return "Your bank declined the payment. Try another card or pay with cash.";
}

/** Below this a Paystack transfer fee eats too much of the payout to be worth it. */
const MIN_WITHDRAWAL_KOBO = 10000; // ₦100

/**
 * Lets a rider move their withdrawable balance to their own bank account.
 *
 * Balances only accumulate here when payoutOnDelivery could not transfer at
 * delivery time — usually because no bank details were saved yet — or when a
 * transfer failed and was reverted. Until now the rider app showed a "Withdraw"
 * button with no handler and no backend behind it, so those funds were stuck
 * until an admin cleared them by hand.
 */
export const requestWithdrawal = onCall(
  {
    region: "us-central1",
    secrets: ["PAYSTACK_SECRET_KEY", "BANK_ENCRYPTION_KEY"],
  },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "You must be logged in");
    }

    // The payee is always the caller. Taking an id from the payload would let
    // any authenticated user drain someone else's balance.
    const riderId = request.auth.uid;
    const riderRef = firestore.collection("riders").doc(riderId);

    const PAYSTACK_SECRET = process.env.PAYSTACK_SECRET_KEY;
    if (!PAYSTACK_SECRET) {
      throw new HttpsError("failed-precondition", "Payouts are not configured");
    }

    // Check the destination before reserving anything — no point holding funds
    // we have no way to send.
    const detailsSnap = await riderRef.collection("payoutDetails").limit(1).get();
    if (detailsSnap.empty) {
      throw new HttpsError(
        "failed-precondition",
        "Add your bank account before withdrawing."
      );
    }

    const payoutDetailsDoc = detailsSnap.docs[0];
    const payoutDetails = payoutDetailsDoc.data();
    const accountNumber = decryptAccountNumber(payoutDetails.accountNumber as string);
    if (!accountNumber) {
      throw new HttpsError(
        "failed-precondition",
        "Your saved bank account could not be read. Please remove and re-add it."
      );
    }

    // Reserve atomically before calling Paystack: two quick taps must not both
    // pass the balance check and withdraw the same money twice.
    const payoutRef = firestore.collection("rider_payouts").doc();
    const amountKobo: number = await firestore.runTransaction(async (tx) => {
      const snap = await tx.get(riderRef);
      const available = Number(snap.data()?.withdrawableBalanceKobo ?? 0);

      if (available < MIN_WITHDRAWAL_KOBO) {
        throw new HttpsError(
          "failed-precondition",
          `You need at least ₦${MIN_WITHDRAWAL_KOBO / 100} available to withdraw.`
        );
      }

      tx.update(riderRef, {
        withdrawableBalanceKobo: admin.firestore.FieldValue.increment(-available),
        processingPayoutsKobo: admin.firestore.FieldValue.increment(available),
      });

      // orderId is null: this payout settles a balance, not one delivery. The
      // transfer webhooks key off paystackReference and riderId, so they handle
      // it unchanged.
      tx.set(payoutRef, {
        riderId,
        orderId: null,
        amountKobo: available,
        status: "processing",
        reason: "rider_withdrawal",
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      return available;
    });

    try {
      let recipientCode = payoutDetails.recipientCode as string | undefined;

      if (!recipientCode) {
        const recipientResp = await axios.post(
          "https://api.paystack.co/transferrecipient",
          {
            type: "nuban",
            name: payoutDetails.accountName,
            account_number: accountNumber,
            bank_code: payoutDetails.bankCode,
            currency: "NGN",
          },
          {
            headers: {
              Authorization: `Bearer ${PAYSTACK_SECRET}`,
              "Content-Type": "application/json",
            },
          }
        );
        recipientCode = recipientResp.data.data.recipient_code as string;
        await payoutDetailsDoc.ref.update({ recipientCode });
      }

      const transferResp = await axios.post(
        "https://api.paystack.co/transfer",
        {
          source: "balance",
          amount: amountKobo,
          recipient: recipientCode,
          reason: "GoShats withdrawal",
          reference: payoutRef.id,
        },
        {
          headers: {
            Authorization: `Bearer ${PAYSTACK_SECRET}`,
            "Content-Type": "application/json",
          },
        }
      );

      await payoutRef.update({
        paystackReference: transferResp.data.data.reference,
        transferCode: transferResp.data.data.transfer_code,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      logger.info(`💸 Withdrawal initiated ₦${amountKobo / 100}`, {
        riderId,
        payoutId: payoutRef.id,
      });

      return { amountKobo, payoutId: payoutRef.id };
    } catch (error: any) {
      // Paystack never accepted the transfer, so put the money back exactly as
      // reserved. (transfer.failed covers the case where it was accepted and
      // failed later.)
      await firestore
        .runTransaction(async (tx) => {
          tx.update(riderRef, {
            processingPayoutsKobo: admin.firestore.FieldValue.increment(-amountKobo),
            withdrawableBalanceKobo: admin.firestore.FieldValue.increment(amountKobo),
          });
          tx.update(payoutRef, {
            status: "failed",
            failureReason:
              error.response?.data?.message || error.message || "Transfer could not be initiated",
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          });
        })
        .catch((revertErr: any) => {
          logger.error(
            `CRITICAL: could not revert withdrawal for rider ${riderId} — manual fix needed`,
            revertErr
          );
        });

      logger.error("Withdrawal failed", error.response?.data || error.message);

      // Paystack's transfer errors mix problems the rider can act on with ones
      // that are entirely ours — an empty platform balance, or transfers not
      // being enabled on the account. Showing a rider "You cannot initiate
      // third party payouts at this time" tells them nothing they can use and
      // reads like their account is at fault. Keep the real reason in the logs
      // and on the payout record for admin, and tell the rider it's on us.
      const paystackMessage = error.response?.data?.message as string | undefined;
      const platformSide = /balance|third[- ]party|payout|not enough/i.test(
        paystackMessage ?? ""
      );

      throw new HttpsError(
        "internal",
        platformSide
          ? "Withdrawals are temporarily unavailable. Your balance is unchanged — please try again later."
          : paystackMessage ||
              "Withdrawal could not be completed. Your balance is unchanged."
      );
    }
  }
);
