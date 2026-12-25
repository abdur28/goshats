import { useState, useEffect } from "react";
import {
  onSnapshot,
  query,
  collection,
  where,
  orderBy,
  limit,
} from "firebase/firestore";
import { db } from "@goshats/firebase";
import type { Order } from "@goshats/types";
import { useAuthStore } from "@/store/auth-store";

export function useIncomingRequests(isOnline?: boolean) {
  const user = useAuthStore((s) => s.user);
  const approved = useAuthStore((s) => s.riderProfile?.status === "approved");
  const [requests, setRequests] = useState<Order[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    if (!isOnline || !user || !approved) {
      setRequests([]);
      setIsLoading(false);
      return;
    }

    const q = query(
      collection(db, "orders"),
      where("riderId", "==", user.uid),
      where("status", "==", "pending"),
      orderBy("createdAt", "desc"),
      limit(20)
    );

    const unsubscribe = onSnapshot(q, (snap) => {
      // No age check here: the server cancels unanswered requests, and a phone
      // with the wrong time would hide good ones.
      const orders = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as Order);

      setRequests(orders);
      setIsLoading(false);
    });

    return () => unsubscribe();
  }, [user, approved, isOnline]);

  const dismissRequest = (id: string) => {
    setRequests((prev) => prev.filter((r) => r.id !== id));
  };

  return { requests, isLoading, dismissRequest };
}
