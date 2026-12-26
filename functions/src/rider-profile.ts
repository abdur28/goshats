import { onDocumentWritten } from "firebase-functions/v2/firestore";
import { firestore } from "./admin";

/**
 * What customers may see of a rider. Everything else on riders/{uid} (phone,
 * email, earnings, push tokens) is for the rider alone. The phone number is
 * shared only with the customer of an accepted delivery: see shareContacts.
 */
const PUBLIC_FIELDS = [
  "surname",
  "otherName",
  "profilePhotoUrl",
  "vehicleType",
  "vehiclePlate",
  "vehicleModel",
  "vehicleColor",
  "status",
  "tier",
  "averageRating",
  "totalRatings",
  "totalTrips",
];

export function publicProfile(rider: FirebaseFirestore.DocumentData) {
  const approved = rider.status === "approved";
  const isOnline = approved && rider.isOnline === true;
  return {
    ...Object.fromEntries(PUBLIC_FIELDS.map((field) => [field, rider[field] ?? null])),
    isOnline,
    isAvailable: isOnline && rider.isAvailable === true,
    // Where a rider is, is nobody's business once they stop working.
    currentLocation: isOnline ? rider.currentLocation ?? null : null,
    geohash: isOnline ? rider.geohash ?? null : null,
  };
}

const same = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Copies the current state, not the event's: events can arrive out of order. */
export async function syncRiderProfile(uid: string): Promise<void> {
  const source = firestore.doc(`riders/${uid}`);
  const target = firestore.doc(`riderProfiles/${uid}`);
  await firestore.runTransaction(async (tx) => {
    const [rider, profile] = await tx.getAll(source, target);
    if (!rider.exists) {
      if (profile.exists) tx.delete(target);
      return;
    }
    const next: Record<string, unknown> = publicProfile(rider.data()!);
    const current = profile.data() ?? {};
    if (profile.exists && Object.keys(next).every((k) => same(next[k], current[k]))) return;
    tx.set(target, next);
  });
}

export const mirrorRiderProfile = onDocumentWritten(
  { document: "riders/{uid}", retry: true },
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    // Most writes are the rider's phone saying "still here".
    if (before && after && same(publicProfile(before), publicProfile(after))) return;
    await syncRiderProfile(event.params.uid);
  }
);

/**
 * Gives the two people on a delivery each other's phone number, once the rider
 * has accepted. Neither can read the other's account.
 */
export async function shareContacts(
  orderId: string,
  order: FirebaseFirestore.DocumentData
): Promise<void> {
  const [customer, rider] = await firestore.getAll(
    firestore.doc(`users/${order.customerId}`),
    firestore.doc(`riders/${order.riderId}`)
  );
  const c = customer.data();
  await firestore.doc(`orders/${orderId}`).update({
    contacts: {
      customerName: [c?.otherName, c?.surname].filter(Boolean).join(" "),
      customerPhone: c?.phone || order.pickup?.contactPhone || "",
      customerPhotoUrl: c?.profilePhotoUrl ?? null,
      riderPhone: rider.data()?.phone ?? "",
    },
  });
}
