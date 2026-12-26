import { usePricingStore } from "@/store/pricing-store";
import type { Order } from "@goshats/types";
import { useCallback } from "react";

type Priced = Pick<Order, "fareAmountKobo" | "tipAmountKobo">;

/** What a rider keeps of an order: their share of the fare, plus any tip. */
export function useRiderEarning() {
  // Same default as payoutOnDelivery, which does the paying.
  const share = usePricingStore((s) => s.settings?.riderSharePercent ?? 100);
  return useCallback(
    (order: Priced) =>
      Math.round(((order.fareAmountKobo ?? 0) * share) / 100) +
      (order.tipAmountKobo ?? 0),
    [share],
  );
}
