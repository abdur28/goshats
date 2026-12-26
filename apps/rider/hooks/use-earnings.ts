import { useRiderEarning } from "@/hooks/use-rider-earning";
import { useAuthStore } from "@/store/auth-store";
import type { Order } from "@goshats/types";
import { useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { collection, query, where, orderBy, limit, getDocs } from "firebase/firestore";
import { db } from "@goshats/firebase";

type EarningsPeriod = "today" | "week" | "month" | "all";

import { RiderPayout } from "@goshats/types";

interface EarningsData {
  fareKobo: number;
  tipsKobo: number;
  totalKobo: number;
  tripCount: number;
  payouts: RiderPayout[];
}

function getStartDate(period: EarningsPeriod): Date | null {
  const now = new Date();
  switch (period) {
    case "today":
      return new Date(now.getFullYear(), now.getMonth(), now.getDate());
    case "week": {
      const d = new Date(now);
      d.setDate(d.getDate() - 7);
      return d;
    }
    case "month": {
      const d = new Date(now);
      d.setMonth(d.getMonth() - 1);
      return d;
    }
    case "all":
      return null;
  }
}

export function useEarnings() {
  const user = useAuthStore((s) => s.user);
  const riderEarning = useRiderEarning();
  const [period, setPeriod] = useState<EarningsPeriod>("today");
  const [earnings, setEarnings] = useState<EarningsData>({
    fareKobo: 0,
    tipsKobo: 0,
    totalKobo: 0,
    tripCount: 0,
    payouts: [],
  });
  const [isLoading, setIsLoading] = useState(true);

  const fetchEarnings = useCallback(async () => {
    if (!user) return;

    setIsLoading(true);
    try {
      // Fetch delivered orders for earnings summary
      const startDate = getStartDate(period);
      let fareKobo = 0;
      let tipsKobo = 0;
      let tripCount = 0;

      try {
        const snap = await getDocs(
          query(
            collection(db, "orders"),
            where("riderId", "==", user.uid),
            where("status", "==", "delivered"),
            ...(startDate ? [where("createdAt", ">=", startDate)] : []),
            orderBy("createdAt", "desc"),
          ),
        );
        const filtered = snap.docs.map((d) => d.data() as Order);
        fareKobo = filtered.reduce((sum: number, o: Order) => sum + riderEarning({ ...o, tipAmountKobo: 0 }), 0);
        tipsKobo = filtered.reduce((sum: number, o: Order) => sum + (o.tipAmountKobo ?? 0), 0);
        tripCount = filtered.length;
      } catch {
        // Orders query failed — keep zeros
      }

      // Fetch payouts separately so one failure doesn't kill the other
      let payouts: RiderPayout[] = [];
      try {
        const payoutQuery = query(
          collection(db, "rider_payouts"),
          where("riderId", "==", user.uid),
          orderBy("createdAt", "desc"),
          limit(50)
        );
        const payoutDocs = await getDocs(payoutQuery);
        payouts = payoutDocs.docs.map((doc: any) => ({ id: doc.id, ...doc.data() } as RiderPayout));
      } catch {
        // Payout query failed (possibly missing index) — keep empty
      }

      setEarnings({
        fareKobo,
        tipsKobo,
        totalKobo: fareKobo + tipsKobo,
        tripCount,
        payouts,
      });
    } finally {
      setIsLoading(false);
    }
  }, [user, period, riderEarning]);

  // Again each time the tab opens: a delivery may just have been completed.
  useFocusEffect(
    useCallback(() => {
      fetchEarnings();
    }, [fetchEarnings]),
  );

  return { earnings, period, setPeriod, isLoading, refetch: fetchEarnings };
}
