import { doc, onSnapshot, type Unsubscribe } from "firebase/firestore";
import { db } from "../config";
import type { Dispute } from "@goshats/types";

/** The report this customer made about an order. Filed with `reportProblem`. */
export function listenToMyReport(
  orderId: string,
  uid: string,
  callback: (report: Dispute | null) => void
): Unsubscribe {
  return onSnapshot(doc(db, "orders", orderId, "dispute", uid), (snap) =>
    callback(snap.exists() ? ({ id: snap.id, ...snap.data() } as Dispute) : null)
  );
}
