import axios from "axios";
import { logger } from "firebase-functions";
import { HttpsError, onCall } from "firebase-functions/v2/https";
import { firestore } from "./admin";
import { TOKENIZATION_AMOUNT_KOBO } from "./payments";

/** Never opened: the app closes Paystack's page when it is sent here. */
const DONE_URL = "https://www.goshats.com/card-saved";
const CANCEL_URL = "https://www.goshats.com/card-cancelled";

/**
 * Starts saving a card: Paystack's own page takes the card number, so it never
 * reaches the app or our servers. Once the ₦50 is paid, paystackWebhook saves
 * the card and gives the ₦50 back as credit.
 */
export const startCardSave = onCall(
  { secrets: ["PAYSTACK_SECRET_KEY"] },
  async (request) => {
    const uid = request.auth?.uid;
    if (!uid) throw new HttpsError("unauthenticated", "You must be logged in.");

    // The webhook only saves a card paid under the account's own email.
    const email = (await firestore.doc(`users/${uid}`).get()).data()?.email;
    if (!email) {
      throw new HttpsError("failed-precondition", "Add an email to your profile first.");
    }

    try {
      const { data } = await axios.post(
        "https://api.paystack.co/transaction/initialize",
        {
          email,
          amount: TOKENIZATION_AMOUNT_KOBO,
          channels: ["card"],
          callback_url: DONE_URL,
          metadata: { tokenization: true, userId: uid, cancel_action: CANCEL_URL },
        },
        {
          headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}` },
          timeout: 20000,
        }
      );
      return {
        url: data.data.authorization_url as string,
        reference: data.data.reference as string,
        doneUrl: DONE_URL,
        cancelUrl: CANCEL_URL,
      };
    } catch (error: any) {
      // Never log the axios error itself: it carries the key.
      logger.error("Could not start a card save", {
        uid,
        status: error.response?.status,
        message: error.response?.data?.message,
      });
      throw new HttpsError("unavailable", "Couldn't open the payment page. Please try again.");
    }
  }
);
