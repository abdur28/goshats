import { useAuthStore } from "@/store/auth-store";
import { getRiderOrders } from "@goshats/firebase/src/firestore/orders";
import type { Order } from "@goshats/types";
import type { DocumentSnapshot } from "firebase/firestore";
import { useCallback, useRef, useState } from "react";

export function useOrders(pageSize: number = 20) {
  const uid = useAuthStore((s) => s.user?.uid);
  const [orders, setOrders] = useState<Order[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(true);
  // Refs, not state: the list asks for the next page while the first is still
  // loading, and must not be answered with the first page a second time.
  const loading = useRef(false);
  const lastDoc = useRef<DocumentSnapshot | null>(null);

  const load = useCallback(
    async (fromStart: boolean) => {
      if (!uid || loading.current) return;
      if (!fromStart && !lastDoc.current) return;

      loading.current = true;
      setIsLoading(true);
      setError(null);
      try {
        const result = await getRiderOrders(
          uid,
          pageSize,
          fromStart ? undefined : (lastDoc.current ?? undefined),
        );
        lastDoc.current = result.lastDoc;
        setOrders((prev) => (fromStart ? result.orders : [...prev, ...result.orders]));
        setHasMore(result.orders.length === pageSize);
      } catch (err: any) {
        setError(err.message || "Failed to load orders");
      } finally {
        loading.current = false;
        setIsLoading(false);
      }
    },
    [uid, pageSize],
  );

  const loadMore = useCallback(() => load(false), [load]);
  const refresh = useCallback(() => load(true), [load]);

  return { orders, isLoading, error, loadMore, refresh, hasMore };
}
