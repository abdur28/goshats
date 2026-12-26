import {
  collection,
  doc,
  getDocs,
  onSnapshot,
  updateDoc,
  query,
  orderBy,
  type Unsubscribe,
} from "firebase/firestore";
import { db } from "../config";
import type { OrderStop } from "@goshats/types";

function stopsRef(orderId: string) {
  return collection(db, "orders", orderId, "stops");
}

export async function getStops(orderId: string): Promise<OrderStop[]> {
  const q = query(stopsRef(orderId), orderBy("sequence", "asc"));
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }) as OrderStop);
}

export function listenToStops(
  orderId: string,
  callback: (stops: OrderStop[]) => void
): Unsubscribe {
  return onSnapshot(
    query(stopsRef(orderId), orderBy("sequence", "asc")),
    (snap) => callback(snap.docs.map((d) => ({ id: d.id, ...d.data() }) as OrderStop)),
    () => callback([])
  );
}

export async function updateStopStatus(
  orderId: string,
  stopId: string,
  status: OrderStop["status"],
  deliveredAt?: Date
): Promise<void> {
  await updateDoc(doc(db, "orders", orderId, "stops", stopId), {
    status,
    deliveredAt: deliveredAt ?? null,
  });
}
