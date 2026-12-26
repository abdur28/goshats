import { listenToStops } from "@goshats/firebase";
import type { Order, OrderStop } from "@goshats/types";
import { useEffect, useState } from "react";

const NONE: OrderStop[] = [];

/** The stops between pickup and drop-off, in the order the customer gave them. */
export function useOrderStops(order: Pick<Order, "id" | "isMultiStop"> | null): OrderStop[] {
  const [stops, setStops] = useState<OrderStop[]>(NONE);
  const id = order?.isMultiStop ? order.id : null;

  useEffect(() => {
    if (!id) return;
    const stop = listenToStops(id, setStops);
    return () => {
      stop();
      setStops(NONE);
    };
  }, [id]);

  return stops;
}
