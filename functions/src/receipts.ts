import { logger } from "firebase-functions";
import admin, { firestore } from "./admin";

/**
 * Store a payment receipt in the payment_receipts collection.
 *
 * @param entityId       - The related entity ID (orderId, userId, etc.)
 * @param paystackData   - Raw Paystack webhook data
 * @param receiptType    - Type: "order", "tokenization", "refund", "transfer"
 * @param additionalInfo - Extra fields to merge into the receipt
 */
export async function storePaymentReceipt(
  entityId: string,
  paystackData: Record<string, any>,
  receiptType: "order" | "tokenization" | "refund" | "transfer",
  additionalInfo: Record<string, any> = {}
): Promise<void> {
  try {
    const userId = additionalInfo.userId || null;
    const authorization = paystackData.authorization || {};
    const customer = paystackData.customer || {};

    const receipt = {
      entityId,
      userId,
      receiptType,

      // Transaction details
      transactionId: paystackData.id || null,
      reference: paystackData.reference || additionalInfo.refundReference || null,
      // Paystack always sends kobo, so always divide. The previous
      // `amount > 10000 ? /100 : amount` heuristic silently recorded anything
      // at or below ₦100 in kobo — a ₦100 payment was stored as 10000 and
      // displayed as ₦10,000, a 100× error exactly at the boundary.
      amount:
        typeof paystackData.amount === "number"
          ? paystackData.amount / 100
          : typeof paystackData.refund_amount === "number"
            ? paystackData.refund_amount / 100
            : 0,
      // Keep the raw value so a receipt can always be reconciled against Paystack.
      amountKobo:
        typeof paystackData.amount === "number"
          ? paystackData.amount
          : typeof paystackData.refund_amount === "number"
            ? paystackData.refund_amount
            : 0,
      currency: paystackData.currency || "NGN",
      channel: paystackData.channel || "paystack",
      status: paystackData.status || "success",

      // Customer details
      customer: customer.email
        ? {
            email: customer.email,
            name: `${customer.first_name || ""} ${customer.last_name || ""}`.trim(),
            phone: customer.phone || null,
          }
        : null,

      // Payment method details
      authorization: authorization.last4
        ? {
            last4: authorization.last4 || "",
            bank: authorization.bank || "",
            brand: authorization.brand || "",
            cardType: authorization.card_type || "",
            channel: authorization.channel || "",
          }
        : null,

      // Additional details
      fees: paystackData.fees || 0,
      gatewayResponse: paystackData.gateway_response || null,

      // Timestamps
      paidAt: paystackData.paid_at
        ? new Date(paystackData.paid_at)
        : admin.firestore.FieldValue.serverTimestamp(),
      createdAt: admin.firestore.FieldValue.serverTimestamp(),

      // Merge additional info
      ...additionalInfo,
    };

    // Named after the payment, so handling an event twice keeps one receipt.
    const id = receipt.reference && `${receiptType}_${String(receipt.reference).replace(/\//g, "_")}`;
    const receipts = firestore.collection("payment_receipts");
    await (id ? receipts.doc(id) : receipts.doc()).set(receipt);

    logger.info("📄 Receipt stored", {
      entityId,
      userId,
      receiptType,
      reference: receipt.reference,
    });
  } catch (error: any) {
    logger.error("❌ Error storing receipt", {
      error: error.message,
      entityId,
      receiptType,
    });
    // Don't throw — receipt storage failure shouldn't break payment processing
  }
}
