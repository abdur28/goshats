import axios from "axios";
import { logger } from "firebase-functions";
import {
  onDocumentCreated,
  onDocumentUpdated,
} from "firebase-functions/v2/firestore";
import { firestore } from "./admin";

/**
 * Decides who gets which email. The admin app holds the designs
 * (goshats-admin/emails) and does the sending.
 */
const SEND_EMAIL_URL =
  process.env.SEND_EMAIL_URL || "https://goshats-admin.vercel.app/api/send-email";
const SECRETS = ["INTERNAL_API_KEY"];
const MAX_AGE_MS = 60 * 60 * 1000;

/**
 * Throws when the mail service is unreachable, so the event is retried. `id`
 * makes a retry harmless: the same id is only sent once.
 */
async function send(
  event: { time: string },
  id: string,
  template: string,
  to: unknown,
  data: Record<string, unknown>
): Promise<void> {
  if (typeof to !== "string" || !to.includes("@")) return;
  try {
    await axios.post(
      SEND_EMAIL_URL,
      { id, template, to: to.trim(), data },
      { headers: { "x-api-key": process.env.INTERNAL_API_KEY }, timeout: 30000 }
    );
  } catch (error: any) {
    // Never log the axios error itself: it carries the key.
    const status = error.response?.status;
    const tooOld = Date.now() - new Date(event.time).getTime() > MAX_AGE_MS;
    const giveUp = tooOld || (status >= 400 && status < 500);
    logger.error("Email not sent", { id, template, status, giveUp });
    if (!giveUp) throw new Error(`Email ${id} not sent (${status ?? "no answer"})`);
  }
}

async function account(collection: "users" | "riders", uid: unknown) {
  if (typeof uid !== "string" || !uid) return null;
  return (await firestore.collection(collection).doc(uid).get()).data() ?? null;
}

const firstName = (person: FirebaseFirestore.DocumentData | null) =>
  person?.otherName || "there";
const shortId = (id: string) => id.slice(0, 8).toUpperCase();

export const emailNewCustomer = onDocumentCreated(
  { document: "users/{uid}", secrets: SECRETS, retry: true },
  async (event) => {
    const user = event.data?.data();
    if (!user) return;
    await send(event, `welcome/${event.params.uid}`, "welcome", user.email, {
      name: firstName(user),
    });
  }
);

export const emailNewRider = onDocumentCreated(
  { document: "riders/{uid}", secrets: SECRETS, retry: true },
  async (event) => {
    const rider = event.data?.data();
    if (!rider) return;
    await send(event, `rider-welcome/${event.params.uid}`, "rider-welcome", rider.email, {
      name: firstName(rider),
    });
  }
);

/** Sent whatever the settings say: it warns of someone redirecting the money. */
export const emailBankAdded = onDocumentCreated(
  { document: "riders/{uid}/payoutDetails/{id}", secrets: SECRETS, retry: true },
  async (event) => {
    const bank = event.data?.data();
    const rider = await account("riders", event.params.uid);
    if (!bank || !rider) return;
    await send(event, `bank-added/${event.params.id}`, "bank-added", rider.email, {
      name: firstName(rider),
      bank: bank.bankName,
      account: bank.accountNumberLast4 ? `Ends in ${bank.accountNumberLast4}` : "",
      accountName: bank.accountName,
    });
  }
);

/** Delivered, and the money is in: a card can still be charged after delivery. */
function isSettled(order: FirebaseFirestore.DocumentData): boolean {
  return (
    order.status === "delivered" &&
    (order.paymentMethod === "cash" || order.paymentStatus === "paid")
  );
}

export const emailOrderUpdates = onDocumentUpdated(
  { document: "orders/{orderId}", secrets: SECRETS, retry: true },
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (!before || !after) return;
    const { orderId } = event.params;

    const receipt = !isSettled(before) && isSettled(after);
    const refund =
      before.payment?.refundStatus !== "processed" &&
      after.payment?.refundStatus === "processed";
    if (!receipt && !refund) return;

    const customer = await account("users", after.customerId);
    if (!customer) return;

    if (refund) {
      await send(event, `refund/${orderId}`, "refund", customer.email, {
        name: firstName(customer),
        amountKobo: Number(after.payment.refundAmount) || 0,
        orderId: shortId(orderId),
        dropoff: after.dropoff?.address,
      });
    }

    if (receipt && customer.notifyEmail !== false) {
      const rider = await account("riders", after.riderId);
      const totalKobo =
        after.paymentMethod === "card" && Number.isFinite(after.payment?.amount)
          ? after.payment.amount
          : after.totalAmountKobo;
      await send(event, `receipt/${orderId}`, "receipt", customer.email, {
        totalKobo,
        fareKobo: after.fareAmountKobo,
        bookingFeeKobo: after.bookingFeeKobo,
        discountKobo:
          (Number(after.promoDiscountKobo) || 0) +
          (Number(after.referralCreditsAppliedKobo) || 0),
        pickup: after.pickup?.address,
        dropoff: after.dropoff?.address,
        receiver: after.dropoff?.contactName,
        rider: rider ? `${rider.otherName ?? ""} ${rider.surname ?? ""}`.trim() : "",
        paidWith: after.paymentMethod === "cash" ? "Cash" : "Card",
        orderId: shortId(orderId),
        deliveredAt: new Date(event.time).toLocaleString("en-NG", {
          timeZone: "Africa/Lagos",
          dateStyle: "medium",
          timeStyle: "short",
        }),
      });
    }
  }
);

/** To the team, so a report is not found days later. */
export const emailProblemReported = onDocumentCreated(
  { document: "orders/{orderId}/dispute/{id}", secrets: SECRETS, retry: true },
  async (event) => {
    const report = event.data?.data();
    if (!report) return;
    const { orderId } = event.params;
    const [settings, customer] = await Promise.all([
      firestore.doc("settings/app").get(),
      account("users", report.reporterId),
    ]);
    await send(
      event,
      `problem/${orderId}/${event.params.id}`,
      "problem-reported",
      settings.data()?.supportEmail,
      {
        orderId: shortId(orderId),
        orderPath: orderId,
        reason: String(report.reason ?? "other").replace(/_/g, " "),
        description: report.description,
        name: customer ? `${customer.otherName ?? ""} ${customer.surname ?? ""}`.trim() : "",
        phone: customer?.phone,
      }
    );
  }
);

export const emailPayoutSent = onDocumentUpdated(
  { document: "rider_payouts/{payoutId}", secrets: SECRETS, retry: true },
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (!before || !after) return;
    if (before.status === "completed" || after.status !== "completed") return;

    const rider = await account("riders", after.riderId);
    if (!rider || rider.notifyEmail === false) return;
    await send(event, `payout/${event.params.payoutId}`, "payout", rider.email, {
      name: firstName(rider),
      amountKobo: Number(after.amountKobo) || 0,
      orderId: after.orderId ? shortId(after.orderId) : "",
      reference: after.paystackReference,
    });
  }
);
