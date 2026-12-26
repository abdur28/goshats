import {
  collection,
  doc,
  getDoc,
  updateDoc,
  getDocs,
  onSnapshot,
  query,
  where,
  orderBy,
  limit,
  startAfter,
  writeBatch,
  arrayUnion,
  serverTimestamp,
  type Unsubscribe,
  type DocumentSnapshot,
} from "firebase/firestore";
import { db } from "../config";
import type { ConditionAtPickup, DeliveryStop, Order, OrderStatus } from "@goshats/types";

const ordersRef = collection(db, "orders");

/** Saves the order and the stops between pickup and drop-off as one write. */
export async function createOrder(
  data: Omit<Order, "id" | "createdAt" | "updatedAt">,
  extraStops: DeliveryStop[] = []
): Promise<string> {
  const ref = doc(ordersRef);
  const batch = writeBatch(db);
  batch.set(ref, {
    ...data,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  extraStops.forEach((stop, i) => {
    batch.set(doc(collection(ref, "stops")), {
      ...stop,
      sequence: i + 1,
      status: "pending",
      deliveredAt: null,
    });
  });
  await batch.commit();
  return ref.id;
}

export async function getOrder(orderId: string): Promise<Order | null> {
  const snap = await getDoc(doc(db, "orders", orderId));
  if (!snap.exists()) return null;
  return { id: snap.id, ...snap.data() } as Order;
}

export function listenToOrder(
  orderId: string,
  callback: (order: Order | null) => void
): Unsubscribe {
  return onSnapshot(doc(db, "orders", orderId), (snap) => {
    if (!snap.exists()) {
      callback(null);
      return;
    }
    callback({ id: snap.id, ...snap.data() } as Order);
  });
}

export async function getUserOrders(
  customerId: string,
  limitCount: number = 20,
  afterDoc?: DocumentSnapshot
): Promise<{ orders: Order[]; lastDoc: DocumentSnapshot | null }> {
  let q = query(
    ordersRef,
    where("customerId", "==", customerId),
    orderBy("createdAt", "desc"),
    limit(limitCount)
  );

  if (afterDoc) {
    q = query(
      ordersRef,
      where("customerId", "==", customerId),
      orderBy("createdAt", "desc"),
      startAfter(afterDoc),
      limit(limitCount)
    );
  }

  const snap = await getDocs(q);
  const orders = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as Order);
  const lastDoc = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null;

  return { orders, lastDoc };
}

export async function getRiderOrders(
  riderId: string,
  limitCount: number = 20,
  afterDoc?: DocumentSnapshot
): Promise<{ orders: Order[]; lastDoc: DocumentSnapshot | null }> {
  let q = query(
    ordersRef,
    where("riderId", "==", riderId),
    orderBy("createdAt", "desc"),
    limit(limitCount)
  );

  if (afterDoc) {
    q = query(
      ordersRef,
      where("riderId", "==", riderId),
      orderBy("createdAt", "desc"),
      startAfter(afterDoc),
      limit(limitCount)
    );
  }

  const snap = await getDocs(q);
  const orders = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as Order);
  const lastDoc = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null;

  return { orders, lastDoc };
}

export async function updateOrderStatus(
  orderId: string,
  status: OrderStatus,
  note?: string
): Promise<void> {
  await updateDoc(doc(db, "orders", orderId), {
    status,
    timeline: arrayUnion({
      status,
      timestamp: new Date(),
      note: note ?? null,
    }),
    updatedAt: serverTimestamp(),
  });
}

export async function acceptOrder(
  orderId: string,
  riderId: string
): Promise<void> {
  await updateDoc(doc(db, "orders", orderId), {
    riderId,
    status: "accepted",
    timeline: arrayUnion({
      status: "accepted",
      timestamp: new Date(),
      note: null,
    }),
    updatedAt: serverTimestamp(),
  });
}

export async function updateConditionAtPickup(
  orderId: string,
  condition: ConditionAtPickup
): Promise<void> {
  await updateDoc(doc(db, "orders", orderId), {
    conditionAtPickup: condition,
    updatedAt: serverTimestamp(),
  });
}

export async function addTip(
  orderId: string,
  tipAmountKobo: number
): Promise<void> {
  await updateDoc(doc(db, "orders", orderId), {
    tipAmountKobo,
    updatedAt: serverTimestamp(),
  });
}

export async function cancelOrder(
  orderId: string,
  reason: string
): Promise<void> {
  await updateOrderStatus(orderId, "cancelled", reason);
}

/**
 * Recover from a declined charge-on-accept.
 *
 * Picking a different card re-triggers chargeOnAccept; switching to cash clears
 * the failed state server-side. Only permitted by the rules while
 * paymentStatus is "failed" — paymentStatus itself stays server-owned, so this
 * cannot be used to mark an order paid.
 */
export async function updateOrderPaymentMethod(
  orderId: string,
  paymentMethod: "cash" | "card",
  paymentMethodId: string | null
): Promise<void> {
  await updateDoc(doc(db, "orders", orderId), {
    paymentMethod,
    paymentMethodId,
    updatedAt: serverTimestamp(),
  });
}

export async function setOrderCustomerRating(
  orderId: string,
  ratingId: string
): Promise<void> {
  await updateDoc(doc(db, "orders", orderId), {
    customerRatingId: ratingId,
    updatedAt: serverTimestamp(),
  });
}

const ACTIVE_STATUSES: OrderStatus[] = [
  "pending",
  "accepted",
  "arrived_pickup",
  "picked_up",
  "in_transit",
];

export function listenToActiveOrder(
  customerId: string,
  callback: (order: Order | null) => void
): Unsubscribe {
  const q = query(
    ordersRef,
    where("customerId", "==", customerId),
    where("status", "in", ACTIVE_STATUSES),
    orderBy("createdAt", "desc"),
    limit(1)
  );

  return onSnapshot(q, (snap) => {
    if (snap.empty) {
      callback(null);
      return;
    }
    const doc = snap.docs[0];
    callback({ id: doc.id, ...doc.data() } as Order);
  });
}
