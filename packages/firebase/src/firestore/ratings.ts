import {
  collection,
  doc,
  writeBatch,
  getDocs,
  query,
  where,
  orderBy,
  limit,
  serverTimestamp,
} from "firebase/firestore";
import { db } from "../config";
import type { Rating } from "@goshats/types";

const ratingsRef = collection(db, "ratings");

/** Saves the customer's rating and marks the order rated, both or neither. */
export async function rateOrder(
  data: Omit<Rating, "id" | "createdAt">
): Promise<void> {
  const ref = doc(ratingsRef);
  const batch = writeBatch(db);
  batch.set(ref, { ...data, createdAt: serverTimestamp() });
  batch.update(doc(db, "orders", data.orderId), {
    customerRatingId: ref.id,
    updatedAt: serverTimestamp(),
  });
  await batch.commit();
}

export async function getOrderRatings(orderId: string): Promise<Rating[]> {
  const q = query(ratingsRef, where("orderId", "==", orderId));
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }) as Rating);
}

export async function getUserRatings(
  userId: string,
  limitCount: number = 20
): Promise<Rating[]> {
  const q = query(
    ratingsRef,
    where("ratedId", "==", userId),
    orderBy("createdAt", "desc"),
    limit(limitCount)
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }) as Rating);
}
