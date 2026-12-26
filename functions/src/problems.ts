import { logger } from "firebase-functions";
import { onDocumentUpdated } from "firebase-functions/v2/firestore";
import { HttpsError, onCall } from "firebase-functions/v2/https";
import admin, { firestore } from "./admin";
import { getPushTokens, sendToExpo, storeNotification } from "./utils";

const REASONS = [
  "item_damaged",
  "item_missing",
  "wrong_item",
  "not_delivered",
  "rider_behaviour",
  "other",
];
const REPORT_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_LENGTH = 1000;

/** Only a photo this customer uploaded for this order. */
function isOwnPhoto(url: unknown, orderId: string, uid: string): url is string {
  return (
    typeof url === "string" &&
    /^https:\/\/firebasestorage\.googleapis\.com\//.test(url) &&
    decodeURIComponent(new URL(url).pathname).includes(
      `/o/dispute-photos/${orderId}/${uid}/`
    )
  );
}

/**
 * A customer reports something wrong with a delivery. It appears in the admin
 * under Disputes. Written here and not by the app, so nobody can file a report
 * that already says "resolved" or names a refund.
 */
export const reportProblem = onCall(async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "You must be logged in.");

  const { orderId, reason, description, photoUrl } = (request.data ?? {}) as Record<
    string,
    unknown
  >;
  if (typeof orderId !== "string" || !/^[\w-]{1,128}$/.test(orderId)) {
    throw new HttpsError("invalid-argument", "Choose a delivery to report.");
  }
  if (typeof reason !== "string" || !REASONS.includes(reason)) {
    throw new HttpsError("invalid-argument", "Choose what went wrong.");
  }
  const text = typeof description === "string" ? description.trim() : "";
  if (text.length < 10 || text.length > MAX_LENGTH) {
    throw new HttpsError("invalid-argument", "Tell us what happened in a sentence or two.");
  }
  if (photoUrl != null && !isOwnPhoto(photoUrl, orderId, uid)) {
    throw new HttpsError("invalid-argument", "Add the photo again.");
  }

  const orderRef = firestore.doc(`orders/${orderId}`);
  const reportRef = orderRef.collection("dispute").doc(uid);
  await firestore.runTransaction(async (tx) => {
    const [order, report] = await tx.getAll(orderRef, reportRef);
    const data = order.data();
    if (!data || data.customerId !== uid) {
      throw new HttpsError("not-found", "We couldn't find this delivery.");
    }
    if (report.exists) {
      throw new HttpsError("already-exists", "You already reported this delivery.");
    }
    if (data.status === "pending") {
      throw new HttpsError(
        "failed-precondition",
        "No rider has accepted this order yet. You can cancel it instead."
      );
    }
    const placedAt = data.createdAt?.toMillis?.() ?? 0;
    if (Date.now() - placedAt > REPORT_WINDOW_MS) {
      throw new HttpsError(
        "failed-precondition",
        "Problems can be reported within 14 days. Please contact support."
      );
    }
    const now = admin.firestore.FieldValue.serverTimestamp();
    tx.create(reportRef, {
      orderId,
      reportedBy: "customer",
      reporterId: uid,
      reason,
      description: text,
      pickupPhotoUrl: photoUrl ?? null,
      status: "open",
      resolution: null,
      refundAmountKobo: null,
      resolvedAt: null,
      resolvedBy: null,
      createdAt: now,
    });
    tx.update(orderRef, { hasDispute: true, updatedAt: now });
  });
  logger.info("Problem reported", { orderId, reason });
  return { reported: true };
});

const isClosed = (status: unknown) => status === "resolved" || status === "dismissed";

/** Tells the customer once the team has answered their report. */
export const onProblemAnswered = onDocumentUpdated(
  "orders/{orderId}/dispute/{reportId}",
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (!before || !after || isClosed(before.status) || !isClosed(after.status)) return;
    if (after.reportedBy !== "customer" || !after.reporterId) return;

    const { orderId } = event.params;
    const refund = Number(after.refundAmountKobo) || 0;
    const title = "We answered your report";
    const body = [
      after.resolution,
      refund > 0 && `₦${(refund / 100).toLocaleString("en-NG")} is on its way back to your card.`,
    ]
      .filter(Boolean)
      .join(" ");
    const data = { orderId, screen: "order" };

    await storeNotification("users", after.reporterId, {
      id: `problem_answered_${orderId}`,
      title,
      body,
      type: "order_update",
      data,
    });
    const tokens = await getPushTokens("users", after.reporterId);
    if (tokens.length > 0) await sendToExpo(tokens, title, body, { ...data, type: "order_update" });
  }
);
