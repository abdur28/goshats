import { listenToTracking } from "@goshats/firebase";
import type { TrackingPoint } from "@goshats/types";
import { useEffect, useState } from "react";

/** Even a rider standing still reports every 15 seconds. */
const QUIET_MS = 60_000;

/**
 * The rider's latest position on an order, and how long they have been silent:
 * `quietMinutes` is null while updates come in normally.
 */
export function useRiderTrack(orderId: string | null) {
  const [point, setPoint] = useState<TrackingPoint | null>(null);
  const [heardAt, setHeardAt] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    setPoint(null);
    setHeardAt(null);
    if (!orderId) return;

    let first = true;
    return listenToTracking(orderId, (next) => {
      if (!next) return;
      setPoint(next);
      // The first point may be old. After that, go by when it arrived here:
      // phones with a wrong clock are common.
      const written = first ? (next.timestamp?.toMillis?.() ?? Infinity) : Infinity;
      setHeardAt(Math.min(Date.now(), written));
      setNow(Date.now());
      first = false;
    });
  }, [orderId]);

  useEffect(() => {
    if (heardAt == null) return;
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, [heardAt]);

  const silence = heardAt == null ? 0 : now - heardAt;
  return {
    point,
    quietMinutes: silence >= QUIET_MS ? Math.floor(silence / 60_000) : null,
  };
}
