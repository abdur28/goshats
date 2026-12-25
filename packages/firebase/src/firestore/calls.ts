import { doc, onSnapshot, type Unsubscribe } from "firebase/firestore";
import { db } from "../config";

export type CallStatus =
  | "ringing"
  | "accepted"
  | "ended"
  | "declined"
  | "cancelled"
  | "missed"
  | "failed";

/** Follows a call so each side knows when the other declines or hangs up. */
export function listenToCallStatus(
  callId: string,
  callback: (status: CallStatus) => void
): Unsubscribe {
  return onSnapshot(
    doc(db, "calls", callId),
    (snap) => {
      const status = snap.data()?.status;
      if (status) callback(status);
    },
    // LiveKit still reports the other side leaving, so a call survives this.
    (error) => console.warn("[calls] status listener failed:", error.code)
  );
}
