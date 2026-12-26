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
import { ACTIVE_ORDER_STATUSES } from "@/lib/location-task";
import { useAuthStore } from "@/store/auth-store";
import { useDeliveryStore } from "@/store/delivery-store";

export function useActiveOrder() {
  const user = useAuthStore((s) => s.user);
  const { setActiveOrder } = useDeliveryStore();
  const [order, setOrder] = useState<Order | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    if (!user) {
      setIsLoading(false);
      return;
    }

    const q = query(
      collection(db, "orders"),
      where("riderId", "==", user.uid),
      where("status", "in", ACTIVE_ORDER_STATUSES),
      orderBy("createdAt", "desc"),
      limit(1)
    );

    const unsubscribe = onSnapshot(q, (snap) => {
      if (snap.empty) {
        setOrder(null);
        setActiveOrder(null);
        setIsLoading(false);
        return;
      }

      const doc = snap.docs[0];
      const activeOrder = { id: doc.id, ...doc.data() } as Order;
      setOrder(activeOrder);
      setActiveOrder(activeOrder);
      setIsLoading(false);
    });

    return () => unsubscribe();
  }, [user]);

  return { order, isLoading };
}
