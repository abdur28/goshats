import { logger } from "firebase-functions";
import { onCall, HttpsError } from "firebase-functions/v2/https";
import admin, { firestore } from "./admin";

const UNFINISHED = ["pending", "accepted", "arrived_pickup", "picked_up", "in_transit"];

/**
 * Deletes the caller's account: profile, saved cards or bank accounts,
 * documents, photos and sign-in. Orders and payments stay, as records.
 *
 * Done here because the app can't: Firebase refuses to delete a sign-in that
 * is a few minutes old, which left accounts that could log in to nothing.
 */
export const deleteMyAccount = onCall(async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "You must be logged in.");

  const [user, rider, asCustomer, asRider] = await Promise.all([
    firestore.doc(`users/${uid}`).get(),
    firestore.doc(`riders/${uid}`).get(),
    ...["customerId", "riderId"].map((field) =>
      firestore
        .collection("orders")
        .where(field, "==", uid)
        .where("status", "in", UNFINISHED)
        .limit(1)
        .get()
    ),
  ]) as [
    FirebaseFirestore.DocumentSnapshot,
    FirebaseFirestore.DocumentSnapshot,
    FirebaseFirestore.QuerySnapshot,
    FirebaseFirestore.QuerySnapshot,
  ];

  if (!asCustomer.empty || !asRider.empty) {
    throw new HttpsError(
      "failed-precondition",
      "You have a delivery in progress. Finish or cancel it first."
    );
  }
  const owedKobo =
    Number(rider.data()?.withdrawableBalanceKobo ?? 0) +
    Number(rider.data()?.processingPayoutsKobo ?? 0);
  if (owedKobo > 0) {
    throw new HttpsError(
      "failed-precondition",
      "You still have money in your wallet. Withdraw it and wait for it to arrive first."
    );
  }

  const bucket = admin.storage().bucket();
  await Promise.all(
    ["profile-photos", "rider-documents"].map((folder) =>
      bucket.deleteFiles({ prefix: `${folder}/${uid}/` })
    )
  );
  await Promise.all([
    user.exists && firestore.recursiveDelete(user.ref),
    rider.exists && firestore.recursiveDelete(rider.ref),
    firestore.doc(`callDevices/${uid}`).delete(),
  ]);
  // Last, so a failure above can be tried again.
  await admin.auth().deleteUser(uid);
  logger.info("Account deleted by its owner", { uid });
  return { deleted: true };
});
