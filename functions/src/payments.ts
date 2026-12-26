import * as crypto from "crypto";
import axios from "axios";
import { logger } from "firebase-functions";
import { onRequest, type Request } from "firebase-functions/v2/https";
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { onDocumentUpdated } from "firebase-functions/v2/firestore";
import { onSchedule } from "firebase-functions/v2/scheduler";
import admin, { firestore } from "./admin";
import { storeNotification, sendToExpo, getPushTokens, decryptAccountNumber } from "./utils";
import { getPayoutDestination } from "./payout-details";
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

    const expected = Buffer.from(hash);
    const received = Buffer.from(String(signature));
    if (
      expected.length !== received.length ||
      !crypto.timingSafeEqual(expected, received)
    ) {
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
// document inside a transaction is atomic.

/** Long enough for any handler here; a crashed one frees its claim after this. */
const CLAIM_MS = 5 * 60 * 1000;

function eventRef(key: string) {
  return firestore.collection("processed_webhook_events").doc(key);
}

/**
 * Runs `work` once per key. If it throws, the claim is released, so the retry
 * Paystack sends after our 500 really does the work instead of being taken for
 * a duplicate.
 *
 * @returns false when the key was already done
 */
async function runOnce(key: string, work: () => Promise<void>): Promise<boolean> {
  const ref = eventRef(key);
  const state = await firestore.runTransaction(async (tx) => {
    const data = (await tx.get(ref)).data();
    // Markers from before this change have no status and mean "done".
    if (data && data.status !== "processing") return "done";
    if (data && data.claimedUntil.toMillis() > Date.now()) return "busy";
    tx.set(ref, {
      key,
      status: "processing",
      claimedUntil: admin.firestore.Timestamp.fromMillis(Date.now() + CLAIM_MS),
    });
    return "claimed";
  });

  if (state === "done") return false;
  if (state === "busy") throw new Error(`${key} is still being processed`);

  try {
    await work();
  } catch (error) {
    await ref.delete().catch(() => {});
    throw error;
  }
  await ref.set({
    key,
    status: "done",
    processedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  return true;
}

/**
 * Applies a balance change once per key. The marker and the change are written
 * together, so neither can happen without the other.
 */
async function applyOnce(
  key: string,
  change: (tx: FirebaseFirestore.Transaction) => Promise<void>
): Promise<boolean> {
  const ref = eventRef(key);
  return firestore.runTransaction(async (tx) => {
    if ((await tx.get(ref)).exists) return false;
    await change(tx);
    tx.set(ref, {
      key,
      status: "done",
      processedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return true;
  });
}

// ── Paystack requests ───────────────────────────────────────────────

const PAYSTACK = "https://api.paystack.co";

function paystackConfig() {
  const secret = process.env.PAYSTACK_SECRET_KEY;
  if (!secret) throw new Error("PAYSTACK_SECRET_KEY not configured");
  return {
    headers: {
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/json",
    },
    timeout: 25_000,
  };
}

/**
 * Whether Paystack definitely turned a request down. A timeout or a 5xx says
 * nothing: the money may well have moved.
 */
function definitelyRefused(error: any): boolean {
  const status = error?.response?.status;
  return typeof status === "number" && status >= 400 && status < 500 && status !== 408 && status !== 429;
}

function paystackMessage(error: any): string {
  return error?.response?.data?.message || error?.message || "Unknown error";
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

function straightLineMeters(a: any, b: any): number {
  const points = [a?.latitude, a?.longitude, b?.latitude, b?.longitude].map(Number);
  if (!points.every(Number.isFinite)) return 0;
  const [lat1, lng1, lat2, lng2] = points.map((deg) => (deg * Math.PI) / 180);
  const h =
    Math.sin((lat2 - lat1) / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin((lng2 - lng1) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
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

  // The distance comes from the customer's phone. No road is shorter than the
  // straight line, so a smaller number is a mistake or a cheat.
  const distanceMeters = Math.max(
    Number(order.estimatedDistanceMeters) || 0,
    straightLineMeters(order.pickup?.location, order.dropoff?.location)
  );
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
    const perUserLimit = Number(promo?.perUserLimit ?? 0);
    const usage = customerId
      ? (await promoSnap.ref.collection("usages").doc(customerId).get()).data()
      : undefined;
    // Uses recorded before usedCount existed count as one.
    const usedByCustomer = usage ? Number(usage.usedCount ?? 1) : 0;

    const usable =
      promoSnap.exists &&
      (perUserLimit === 0 || usedByCustomer < perUserLimit) &&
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

/** Stops between pickup and drop-off, used by the fare formula. */
async function countExtraStops(orderId: string): Promise<number> {
  const stops = await firestore
    .collection("orders")
    .doc(orderId)
    .collection("stops")
    .get();
  return stops.size;
}

// ── Handle charge.success ────────────────────────────────────────────

/**
 * What settings/payments and the booking summary charge to tokenise a card.
 * The amount is credited straight back to the customer's wallet, so it has to
 * be pinned server-side rather than taken from the charge — see the guard in
 * handleChargeSuccess.
 */
export const TOKENIZATION_AMOUNT_KOBO = 5000;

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

  let spent = 0;
  const applied = await applyOnce(`credits_spent:${orderId}`, async (tx) => {
    const ref = firestore.collection("users").doc(userId);
    const available = Number((await tx.get(ref)).data()?.referralCredits ?? 0);
    spent = Math.max(0, Math.min(available, requestedKobo));
    if (spent === 0) return;
    tx.update(ref, {
      referralCredits: admin.firestore.FieldValue.increment(-spent),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  });
  if (applied) logger.info("Referral credits spent", { userId, orderId, spent, requestedKobo });
}

/** Counts a promo code towards its total and per-customer limits. */
async function recordPromoUse(
  promoCode: unknown,
  userId: string,
  orderId: string
): Promise<void> {
  if (typeof promoCode !== "string" || !promoCode || !userId) return;

  await applyOnce(`promo_used:${orderId}`, async (tx) => {
    const promoRef = firestore.collection("promoCodes").doc(promoCode);
    const usageRef = promoRef.collection("usages").doc(userId);
    const [promo, usage] = await Promise.all([tx.get(promoRef), tx.get(usageRef)]);
    if (!promo.exists) return;
    tx.update(promoRef, { usedCount: admin.firestore.FieldValue.increment(1) });
    tx.set(
      usageRef,
      {
        usedCount: (usage.exists ? Number(usage.data()?.usedCount ?? 1) : 0) + 1,
        usedAt: admin.firestore.FieldValue.serverTimestamp(),
        orderId,
      },
      { merge: true }
    );
  });
}

async function handleChargeSuccess(data: Record<string, any>): Promise<void> {
  const first = await runOnce(`charge.success:${data.reference}`, () =>
    processCharge(data)
  );
  if (!first) logger.info("Duplicate charge.success ignored", { reference: data.reference });
}

async function processCharge(data: Record<string, any>): Promise<void> {
  const reference = data.reference as string;
  const metadata = data.metadata || {};
  const authorization = data.authorization || {};
  const amountKobo = data.amount as number;
  const userId = metadata.userId as string | undefined;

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
    await applyOnce(`card_credit:${reference}`, async (tx) => {
      tx.update(firestore.collection("users").doc(userId), {
        referralCredits: admin.firestore.FieldValue.increment(amountKobo),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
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
    await settleOrderPayment(orderId, userId, reference, amountKobo, data);
  }
}

/**
 * Marks an order paid by a charge, or gives the money back when the order can
 * no longer use it: cancelled meanwhile, switched to cash, or already paid.
 */
async function settleOrderPayment(
  orderId: string,
  userId: string,
  reference: string,
  amountKobo: number,
  data: Record<string, any>
): Promise<void> {
  const orderRef = firestore.collection("orders").doc(orderId);
  const order = (await orderRef.get()).data();
  if (!order) {
    logger.error("Payment references a non-existent order", { orderId, reference });
    return;
  }
  // Both ids come from metadata, which a client can write on its own charges.
  if (order.customerId !== userId) {
    logger.error("Payment userId does not own this order — refusing", { orderId, reference });
    return;
  }

  // A charge we started was priced when it was made. Pricing it again could
  // reject it only because a promo ran out in the meantime.
  let expectedKobo: number;
  if (order.payment?.pendingReference === reference) {
    expectedKobo = Number(order.payment.expectedKobo);
  } else {
    const price = await priceOrder(orderId, order);
    if (!price) throw new Error(`Cannot verify the fare of order ${orderId}`);
    expectedKobo = price.amountKobo;
  }
  // Allow ₦1 of rounding slack, nothing more.
  const coversOrder = amountKobo + 100 >= expectedKobo;

  const outcome = await firestore.runTransaction(async (tx) => {
    const now = (await tx.get(orderRef)).data()!;
    if (now.payment?.paystackReference === reference) return "paid";
    if (now.paymentStatus === "paid" || now.paymentStatus === "refunded") return "already paid";
    if (now.paymentMethod !== "card") return "switched to cash";
    if (!coversOrder) return "too little";

    tx.update(orderRef, {
      paymentStatus: "paid",
      paymentFailureReason: null,
      "payment.paystackReference": reference,
      "payment.amount": amountKobo,
      "payment.channel": data.channel || "card",
      "payment.paidAt": admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return now.status === "cancelled" ? "order cancelled" : "paid";
  });

  await storePaymentReceipt(orderId, data, "order", {
    userId,
    orderId,
    promoCode: order.promoCode ?? null,
    referralCreditsApplied: Number(order.payment?.creditsAppliedKobo ?? 0),
  });

  if (outcome !== "paid") {
    logger.error(`Charge cannot be used (${outcome}) — refunding`, {
      orderId,
      reference,
      amountKobo,
      expectedKobo,
    });
    await requestRefund(orderId, userId, reference, amountKobo);
    return;
  }

  await recordPromoUse(order.promoCode, userId, orderId);
  await spendReferralCredits(userId, Number(order.payment?.creditsAppliedKobo ?? 0), orderId);
  logger.info("✅ Order payment processed", { orderId, reference });
}

/** What the customer has to pay, from server-owned prices and discounts only. */
async function priceOrder(
  orderId: string,
  order: Record<string, any>
): Promise<{ amountKobo: number; creditsAppliedKobo: number } | null> {
  const fare = await recomputeFare(order, await countExtraStops(orderId));
  if (!fare) return null;
  const { promoDiscountKobo, creditsAppliedKobo } = await resolveDiscounts(
    { ...order, id: orderId },
    fare.totalAmountKobo
  );
  return {
    amountKobo: Math.max(0, fare.totalAmountKobo - promoDiscountKobo - creditsAppliedKobo),
    creditsAppliedKobo,
  };
}

/**
 * Sends a charge back to the customer. Paystack confirms with refund.processed,
 * which is what marks the order refunded.
 */
async function requestRefund(
  orderId: string,
  customerId: string,
  reference: string,
  amountKobo: number
): Promise<void> {
  await runOnce(`refund_requested:${reference}`, async () => {
    const orderRef = firestore.collection("orders").doc(orderId);
    const isOrderPayment =
      (await orderRef.get()).data()?.payment?.paystackReference === reference;
    const note = (refundStatus: string) =>
      isOrderPayment
        ? orderRef.update({
            "payment.refundStatus": refundStatus,
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          })
        : Promise.resolve();

    try {
      await axios.post(`${PAYSTACK}/refund`, { transaction: reference }, paystackConfig());
    } catch (error: any) {
      if (!definitelyRefused(error)) throw error;
      logger.error("🚨 Paystack refused a refund — refund this by hand", {
        orderId,
        reference,
        amountKobo,
        reason: paystackMessage(error),
      });
      await note("failed");
      return;
    }

    await note("requested");
    const title = "Refund on the way";
    const body = `We are returning ₦${(amountKobo / 100).toLocaleString()} to your card. Banks usually take a few working days.`;
    await storeNotification("users", customerId, {
      id: `refund_requested_${reference}`,
      title,
      body,
      type: "order_update",
      data: { orderId, screen: "orders" },
    });
    const tokens = await getPushTokens("users", customerId);
    if (tokens.length > 0) {
      await sendToExpo(tokens, title, body, { orderId, screen: "orders", type: "order_update" });
    }
  });
}

/** Gives the money back when a paid order is cancelled, whoever cancelled it. */
export const refundCancelledOrder = onDocumentUpdated(
  { document: "orders/{orderId}", region: "us-central1", secrets: ["PAYSTACK_SECRET_KEY"] },
  async (event) => {
    const before = event.data?.before?.data();
    const after = event.data?.after?.data();
    if (!before || !after) return;
    if (before.status === "cancelled" || after.status !== "cancelled") return;
    await refundIfPaid(event.params.orderId, after);
  }
);

async function refundIfPaid(orderId: string, order: Record<string, any>): Promise<void> {
  const reference = order.payment?.paystackReference as string | undefined;
  const amountKobo = Number(order.payment?.amount ?? 0);
  if (order.paymentStatus !== "paid" || !reference || amountKobo <= 0) return;
  await requestRefund(orderId, order.customerId, reference, amountKobo);
}

// ── Handle refund.processed ──────────────────────────────────────────

async function handleRefundProcessed(data: Record<string, any>): Promise<void> {
  // Redelivery would otherwise re-notify the customer.
  const key = data.refund_reference || data.id || data.transaction_reference;
  await runOnce(`refund.processed:${key}`, () => processRefund(data));
}

async function processRefund(data: Record<string, any>): Promise<void> {
  const { transaction_reference, refund_reference, status } = data;
  const amount = Number(data.amount) || 0;

  if (status !== "processed") {
    logger.info("Refund not processed", { status });
    return;
  }

  const refundAmountNaira = amount / 100;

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
      // Part of the money back (a settled dispute) leaves the order paid.
      ...(amount >= Number(orderData.payment?.amount ?? 0) && { paymentStatus: "refunded" }),
      "payment.refundStatus": "processed",
      "payment.refundReference": refund_reference ?? null,
      "payment.refundAmount": amount,
      "payment.refundedAt": admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

  // Notify customer
  const customerId = orderData.customerId as string;
  const notifId = `refund_${orderDoc.id}_${refund_reference || transaction_reference}`;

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

// ── Rider transfers ──────────────────────────────────────────────────

async function findPayout(reference: string) {
  const found = await firestore
    .collection("rider_payouts")
    .where("paystackReference", "==", reference)
    .limit(1)
    .get();
  if (!found.empty) return found.docs[0].ref;
  // Payouts sent before references were saved up front used the payout's id.
  if (!reference || reference.includes("/")) return null;
  const byId = await firestore.collection("rider_payouts").doc(reference).get();
  return byId.exists ? byId.ref : null;
}

async function notifyRiderOfPayout(riderId: string, id: string, title: string, body: string) {
  await storeNotification("riders", riderId, {
    id,
    title,
    body,
    type: "order_update",
    data: { screen: "earnings" },
  });
  const tokens = await getPushTokens("riders", riderId);
  if (tokens.length > 0) {
    await sendToExpo(tokens, title, body, { screen: "earnings", type: "order_update" });
  }
}

/**
 * Where a payout's money sits in the rider's wallet, by payout status. Status
 * and wallet always change in one transaction, so they cannot disagree.
 */
const WALLET_FIELD: Record<string, string> = {
  processing: "processingPayoutsKobo",
  completed: "completedPayoutsKobo",
  failed: "withdrawableBalanceKobo",
  pending_withdrawal: "withdrawableBalanceKobo",
};

/** @returns the payout, or null if it already had this status */
async function movePayout(
  ref: FirebaseFirestore.DocumentReference,
  to: "completed" | "failed",
  extra: Record<string, unknown>
): Promise<Record<string, any> | null> {
  return firestore.runTransaction(async (tx) => {
    const payout = (await tx.get(ref)).data();
    if (!payout || payout.status === to) return null;

    const now = admin.firestore.FieldValue.serverTimestamp();
    tx.update(ref, { status: to, ...extra, updatedAt: now });
    const from = WALLET_FIELD[payout.status];
    if (payout.riderId && from) {
      const amount = Number(payout.amountKobo) || 0;
      tx.update(firestore.collection("riders").doc(payout.riderId), {
        [from]: admin.firestore.FieldValue.increment(-amount),
        [WALLET_FIELD[to]]: admin.firestore.FieldValue.increment(amount),
        updatedAt: now,
      });
    }
    return payout;
  });
}

async function completePayout(
  ref: FirebaseFirestore.DocumentReference,
  transferCode: string | null
): Promise<boolean> {
  const payout = await movePayout(ref, "completed", {
    completedAt: admin.firestore.FieldValue.serverTimestamp(),
    failureReason: null,
    ...(transferCode && { transferCode }),
  });
  if (!payout) return false;
  if (payout.riderId) {
    await notifyRiderOfPayout(
      payout.riderId,
      `payout_${ref.id}`,
      "Payout Completed! 💰",
      `₦${(Number(payout.amountKobo) / 100).toLocaleString()} has been transferred to your bank account.`
    );
  }
  return true;
}

/** Returns a payout's money to the rider's withdrawable balance. */
async function failPayout(
  ref: FirebaseFirestore.DocumentReference,
  reason: string,
  tellRider = true
): Promise<boolean> {
  const payout = await movePayout(ref, "failed", { failureReason: reason });
  if (!payout) return false;
  if (tellRider && payout.riderId) {
    await notifyRiderOfPayout(
      payout.riderId,
      `payout_failed_${ref.id}`,
      "Payout Failed ⚠️",
      "Your bank transfer didn't go through. The money is back in your GoShats balance and you can withdraw it."
    );
  }
  return true;
}

async function handleTransferSuccess(data: Record<string, any>): Promise<void> {
  if (data.status !== "success") return;
  const ref = await findPayout(data.reference);
  if (!ref) {
    logger.error("🚨 Money was sent for an unknown payout", { reference: data.reference });
    return;
  }
  if (!(await completePayout(ref, data.transfer_code ?? null))) return;

  const payout = (await ref.get()).data()!;
  await storePaymentReceipt(ref.id, data, "transfer", {
    userId: payout.riderId,
    payoutId: ref.id,
    orderId: payout.orderId ?? null,
    recipientName: data.recipient?.name ?? null,
  });
}

/** Also handles transfer.reversed, where the bank returned a completed payout. */
async function handleTransferFailed(data: Record<string, any>): Promise<void> {
  const ref = await findPayout(data.reference);
  if (!ref) {
    logger.error("Transfer failed for an unknown payout", { reference: data.reference });
    return;
  }
  logger.warn("Transfer failed or reversed", { reference: data.reference, reason: data.reason });
  await failPayout(ref, data.reason || "The bank returned this transfer");
}

/**
 * Sends a payout already held in `processingPayoutsKobo`.
 *
 * The reference is saved before Paystack is asked, so its webhook always finds
 * the payout. If Paystack doesn't answer, the money may be on its way: returning
 * it to the wallet then could pay the rider twice, so it stays "processing" until
 * the webhook or reconcilePayments knows.
 *
 * @throws only when Paystack refused; the money is then back in the balance
 */
async function sendPayout(
  payoutRef: FirebaseFirestore.DocumentReference,
  destination: FirebaseFirestore.DocumentSnapshot,
  amountKobo: number,
  reason: string
): Promise<void> {
  let recipient: string;
  try {
    recipient = await getRecipient(destination);
  } catch (error: any) {
    // No transfer was asked for yet, so it is safe to give the money back.
    await failPayout(payoutRef, paystackMessage(error));
    throw error;
  }

  // Paystack wants lowercase references, which Firestore ids are not.
  const reference = `gspo_${crypto.randomUUID()}`;
  await payoutRef.update({ paystackReference: reference, transferRequested: true });

  try {
    const response = await axios.post(
      `${PAYSTACK}/transfer`,
      { source: "balance", amount: amountKobo, recipient, reason, reference },
      paystackConfig()
    );
    await payoutRef.update({ transferCode: response.data?.data?.transfer_code ?? null });
  } catch (error: any) {
    if (definitelyRefused(error)) {
      await failPayout(payoutRef, paystackMessage(error));
      throw error;
    }
    logger.error("No clear answer from Paystack about a transfer — will check again", {
      payoutId: payoutRef.id,
      reference,
      reason: paystackMessage(error),
    });
  }
}

/** The rider's bank account as a Paystack recipient, created once and reused. */
async function getRecipient(destination: FirebaseFirestore.DocumentSnapshot): Promise<string> {
  const details = destination.data()!;
  const saved = details.paystackRecipientCode || details.recipientCode;
  if (saved) return saved;

  const accountNumber = decryptAccountNumber(details.accountNumber as string);
  if (!accountNumber) throw new Error("Could not read the saved bank account");

  const response = await axios.post(
    `${PAYSTACK}/transferrecipient`,
    {
      type: "nuban",
      name: details.accountName,
      account_number: accountNumber,
      bank_code: details.bankCode,
      currency: "NGN",
    },
    paystackConfig()
  );
  const code = response.data.data.recipient_code as string;
  await destination.ref.update({ paystackRecipientCode: code });
  return code;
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

// ── Charge On Accept ────────────────────────────────────────────────────────

/**
 * Charges the customer's saved card the moment a rider accepts.
 *
 * Payment used to happen at booking, which meant a customer could pay and then
 * have the order auto-cancelled minutes later because no rider ever showed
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

    // The event id is unique per change and the same on a redelivery, so the
    // customer can go back to a card that was declined earlier.
    if (!(await applyOnce(`charge_attempt:${event.id}`, async () => {}))) {
      logger.info("Charge attempt already processed", { orderId });
      return;
    }

    const customerId = after.customerId as string;

    const fail = async (reason: string) => {
      // Keep the gateway's exact wording in the logs, but never show it to the
      // customer: Paystack returns things like "Denied by Fraud System", which
      // reads as an accusation and tells them nothing they can act on.
      logger.error(`Charge-on-accept failed for ${orderId}: ${reason}`);
      if (!(await markPaymentFailed(orderRef, reason))) return;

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
      const price = await priceOrder(orderId, after);
      if (!price) {
        await fail("Could not price this order");
        return;
      }
      // Paystack cannot charge less than ₦50, so such a remainder is waived.
      const amountKobo = price.amountKobo < MIN_CHARGE_KOBO ? 0 : price.amountKobo;
      const reference = `acc_${orderId}_${event.id}`;

      // 3. Reserve: write down what is about to be charged, unless the order
      //    was cancelled or paid while we got here.
      const goAhead = await firestore.runTransaction(async (tx) => {
        const now = (await tx.get(orderRef)).data()!;
        const open = now.paymentStatus === "pending" || now.paymentStatus === "failed";
        if (now.status === "cancelled" || now.paymentMethod !== "card" || !open) return false;
        tx.update(orderRef, {
          "payment.creditsAppliedKobo": price.creditsAppliedKobo,
          ...(amountKobo === 0
            ? {
                // Genuinely covered by verified credits/promo.
                paymentStatus: "paid",
                "payment.amount": 0,
                "payment.paidAt": admin.firestore.FieldValue.serverTimestamp(),
              }
            : {
                "payment.pendingReference": reference,
                "payment.expectedKobo": amountKobo,
              }),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        return true;
      });
      if (!goAhead) return;

      if (amountKobo === 0) {
        await recordPromoUse(after.promoCode, customerId, orderId);
        await spendReferralCredits(customerId, price.creditsAppliedKobo, orderId);
        return;
      }

      // 4. Charge.
      const user = (await firestore.collection("users").doc(customerId).get()).data();
      let charge: Record<string, any> | null;
      try {
        const response = await axios.post(
          `${PAYSTACK}/transaction/charge_authorization`,
          {
            authorization_code: authorizationCode,
            email: user?.email ?? "",
            amount: amountKobo,
            reference,
            metadata: { orderId, userId: customerId },
          },
          paystackConfig()
        );
        charge = response.data?.data;
      } catch (error: any) {
        if (definitelyRefused(error)) {
          await fail(paystackMessage(error));
          return;
        }
        // No answer is not a decline: ask what became of it. Should it still go
        // through after we give up, settleOrderPayment sorts it out.
        charge = await lookUpCharge(reference);
      }

      if (charge?.status !== "success") {
        await fail(charge?.gateway_response || "Card was declined");
        return;
      }

      // The webhook does the same; whichever comes first counts.
      await runOnce(`charge.success:${reference}`, () =>
        settleOrderPayment(orderId, customerId, reference, Number(charge!.amount), charge!)
      ).catch((error) =>
        logger.warn("Leaving a successful charge to the webhook", {
          orderId,
          reference,
          error: error.message,
        })
      );
    } catch (error: any) {
      await fail(paystackMessage(error));
    }
  }
);

/** Paystack's smallest charge. */
const MIN_CHARGE_KOBO = 5000;

/** @returns false if the order was paid or cancelled in the meantime */
async function markPaymentFailed(
  orderRef: FirebaseFirestore.DocumentReference,
  reason: string
): Promise<boolean> {
  return firestore.runTransaction(async (tx) => {
    const now = (await tx.get(orderRef)).data();
    if (!now || now.status === "cancelled") return false;
    if (now.paymentStatus !== "pending" && now.paymentStatus !== "failed") return false;
    tx.update(orderRef, {
      paymentStatus: "failed",
      paymentFailureReason: customerFacingDecline(reason),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return true;
  });
}

/** What became of a charge, or null if Paystack never saw it or won't say. */
async function lookUpCharge(reference: string): Promise<Record<string, any> | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    try {
      const response = await axios.get(
        `${PAYSTACK}/transaction/verify/${encodeURIComponent(reference)}`,
        paystackConfig()
      );
      const charge = response.data?.data;
      if (["success", "failed", "abandoned", "reversed"].includes(charge?.status)) return charge;
    } catch (error: any) {
      if (definitelyRefused(error)) return null;
    }
  }
  return null;
}

// ── Payout On Delivery ──────────────────────────────────────────────────────

/**
 * Pays the rider once an order is both delivered and paid, in whichever order
 * those two happen.
 */
export const payoutOnDelivery = onDocumentUpdated(
  {
    document: "orders/{orderId}",
    region: "us-central1",
    // Needs the bank keys too — decryptAccountNumber reads them.
    secrets: ["PAYSTACK_SECRET_KEY", "BANK_ENCRYPTION_KEY", "BANK_ENCRYPTION_KEY_V2"],
  },
  async (event) => {
    const before = event.data?.before?.data();
    const after = event.data?.after?.data();
    if (!before || !after || after.status !== "delivered") return;

    const orderId = event.params.orderId;
    const justDelivered = before.status !== "delivered";
    const justPaid = before.paymentStatus !== "paid" && after.paymentStatus === "paid";
    if (!justDelivered && !justPaid) return;

    if (after.paymentMethod === "cash") {
      // The rider collected the money, so there is nothing to send. No charge
      // also means no webhook, so discounts are used up here instead.
      if (justDelivered && after.customerId) {
        const price = await priceOrder(orderId, after);
        await recordPromoUse(after.promoCode, after.customerId, orderId);
        await spendReferralCredits(
          after.customerId,
          price?.creditsAppliedKobo ?? Number(after.referralCreditsAppliedKobo ?? 0),
          orderId
        );
      }
      return;
    }

    if (after.paymentStatus !== "paid") {
      logger.error(`Order ${orderId} delivered but paymentStatus is ` +
        `"${after.paymentStatus}" — paying the rider once it is paid`);
      return;
    }
    await payRiderForOrder(orderId, after);
  }
);

/** Safe to call again: each order books its rider's earning only once. */
async function payRiderForOrder(orderId: string, order: Record<string, any>): Promise<void> {
  const riderId = order.riderId as string | undefined;
  if (!riderId) {
    logger.error(`Delivered order ${orderId} has no riderId.`);
    return;
  }

  // Payouts from before they were named after their order.
  const older = await firestore
    .collection("rider_payouts")
    .where("orderId", "==", orderId)
    .limit(1)
    .get();
  if (!older.empty) return;

  // From the server's own fare: the order's number is written by the customer
  // app. The rider keeps riderSharePercent of it, the rest is commission.
  const fare = await recomputeFare(order, await countExtraStops(orderId));
  if (!fare) {
    logger.error(`Cannot verify fare for order ${orderId} — refusing payout`);
    return;
  }
  if (Number(order.fareAmountKobo ?? 0) !== fare.fareAmountKobo) {
    logger.warn("Order fare disagrees with server-computed fare", {
      orderId,
      riderId,
      claimedFareKobo: order.fareAmountKobo,
      serverFareKobo: fare.fareAmountKobo,
    });
  }
  const amountKobo = Math.round((fare.fareAmountKobo * fare.riderSharePercent) / 100);
  if (amountKobo <= 0) return;

  const destination = await getPayoutDestination(riderId);
  const status = destination ? "processing" : "pending_withdrawal";
  const payoutRef = firestore.collection("rider_payouts").doc(`order_${orderId}`);

  // The earning is booked before anything is sent, so no later failure can
  // make it disappear.
  const booked = await firestore.runTransaction(async (tx) => {
    if ((await tx.get(payoutRef)).exists) return false;
    const now = admin.firestore.FieldValue.serverTimestamp();
    tx.set(payoutRef, {
      riderId,
      orderId,
      amountKobo,
      status,
      reason: destination ? null : "no_payout_details",
      createdAt: now,
      updatedAt: now,
    });
    tx.update(firestore.collection("riders").doc(riderId), {
      totalEarningsKobo: admin.firestore.FieldValue.increment(amountKobo),
      [WALLET_FIELD[status]]: admin.firestore.FieldValue.increment(amountKobo),
      updatedAt: now,
    });
    return true;
  });
  if (!booked || !destination) return;

  try {
    await sendPayout(
      payoutRef,
      destination,
      amountKobo,
      `GoShats Delivery Earning: Order ${orderId.substring(0, 8)}`
    );
  } catch (error: any) {
    logger.error("Payout refused — kept in the rider's balance", {
      orderId,
      riderId,
      reason: paystackMessage(error),
    });
  }
}

// ── Reconciliation ──────────────────────────────────────────────────────────

/** Give Paystack's own webhooks this long first. */
const RECONCILE_AFTER_MS = 10 * 60 * 1000;
/** A transfer Paystack still doesn't know after this never reached it. */
const NEVER_ARRIVED_MS = 60 * 60 * 1000;

/**
 * Finishes money movements whose webhook or trigger was missed. Only looks at
 * records in the current format (transferRequested, payment.pendingReference):
 * older ones may have been settled by hand.
 */
export async function reconcile(): Promise<void> {
  const age = (doc: FirebaseFirestore.DocumentSnapshot) =>
    Date.now() - (doc.data()?.updatedAt?.toMillis?.() ?? Date.now());
  const each = async (
    docs: FirebaseFirestore.QueryDocumentSnapshot[],
    work: (doc: FirebaseFirestore.QueryDocumentSnapshot) => Promise<unknown>
  ) => {
    for (const doc of docs) {
      if (age(doc) < RECONCILE_AFTER_MS) continue;
      await work(doc).catch((error) =>
        logger.error("Could not reconcile", { path: doc.ref.path, error: paystackMessage(error) })
      );
    }
  };
  const orders = firestore.collection("orders");

  // Transfers without an answer.
  const payouts = await firestore
    .collection("rider_payouts")
    .where("status", "==", "processing")
    .where("transferRequested", "==", true)
    .limit(200)
    .get();
  await each(payouts.docs, async (doc) => {
    const reference = doc.data().paystackReference as string;
    try {
      const response = await axios.get(
        `${PAYSTACK}/transfer/verify/${encodeURIComponent(reference)}`,
        paystackConfig()
      );
      const { status, transfer_code } = response.data.data;
      if (status === "success") await completePayout(doc.ref, transfer_code ?? null);
      else if (["failed", "reversed", "abandoned", "rejected", "blocked"].includes(status)) {
        await failPayout(doc.ref, `Paystack status: ${status}`);
      }
    } catch (error: any) {
      if (error?.response?.status === 404 && age(doc) > NEVER_ARRIVED_MS) {
        await failPayout(doc.ref, "The transfer never reached Paystack");
      } else throw error;
    }
  });

  // Card charges without an answer.
  const unpaid = await orders
    .where("paymentMethod", "==", "card")
    .where("paymentStatus", "==", "pending")
    .limit(200)
    .get();
  await each(
    unpaid.docs.filter((doc) => doc.data().payment?.pendingReference),
    async (doc) => {
      const reference = doc.data().payment.pendingReference as string;
      const charge = await lookUpCharge(reference);
      if (charge?.status === "success") {
        await runOnce(`charge.success:${reference}`, () =>
          settleOrderPayment(doc.id, doc.data().customerId, reference, Number(charge.amount), charge)
        );
      } else {
        await markPaymentFailed(doc.ref, charge?.gateway_response || "Card was declined");
      }
    }
  );

  // Paid orders whose refund or payout trigger was missed.
  const recent = await orders
    .where("paymentStatus", "==", "paid")
    .where("updatedAt", ">", admin.firestore.Timestamp.fromMillis(Date.now() - 3 * 24 * 60 * 60 * 1000))
    .limit(500)
    .get();
  await each(
    recent.docs.filter((doc) => doc.data().payment?.pendingReference),
    async (doc) => {
      const order = doc.data();
      if (order.status === "cancelled" && !order.payment.refundStatus) {
        await refundIfPaid(doc.id, order);
      } else if (order.status === "delivered") {
        await payRiderForOrder(doc.id, order);
      }
    }
  );
}

export const reconcilePayments = onSchedule(
  {
    schedule: "every 15 minutes",
    region: "us-central1",
    timeoutSeconds: 300,
    secrets: ["PAYSTACK_SECRET_KEY", "BANK_ENCRYPTION_KEY", "BANK_ENCRYPTION_KEY_V2"],
  },
  reconcile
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
    secrets: ["PAYSTACK_SECRET_KEY", "BANK_ENCRYPTION_KEY", "BANK_ENCRYPTION_KEY_V2"],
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
    const payoutDetailsDoc = await getPayoutDestination(riderId);
    if (!payoutDetailsDoc) {
      throw new HttpsError(
        "failed-precondition",
        "Add your bank account before withdrawing."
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
      await sendPayout(payoutRef, payoutDetailsDoc, amountKobo, "GoShats withdrawal");

      logger.info(`💸 Withdrawal initiated ₦${amountKobo / 100}`, {
        riderId,
        payoutId: payoutRef.id,
      });

      return { amountKobo, payoutId: payoutRef.id };
    } catch (error: any) {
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
