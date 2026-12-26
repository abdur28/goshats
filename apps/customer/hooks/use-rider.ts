import { useState, useEffect } from "react";
import { listenToRiderProfile } from "@goshats/firebase";
import type { RiderProfile } from "@goshats/types";

export function useRider(riderId: string | null | undefined) {
  const [rider, setRider] = useState<RiderProfile | null>(null);

  useEffect(() => {
    if (!riderId) {
      setRider(null);
      return;
    }

    const unsubscribe = listenToRiderProfile(riderId, setRider);
    return () => unsubscribe();
  }, [riderId]);

  return rider;
}
