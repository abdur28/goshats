import { useLocationStore } from "@/store/location-store";
import { useEffect, useState } from "react";

/** Longer than a missed report, shorter than when the server hides the rider. */
const QUIET_MS = 100_000;

export type VisibilityProblem = "location" | "connection" | null;

/** Why customers can't see a rider who is online or on a delivery, if so. */
export function useVisibilityProblem(tracking: boolean): VisibilityProblem {
  const blocked = useLocationStore((s) => s.locationBlocked);
  const lastReportedAt = useLocationStore((s) => s.lastReportedAt);
  const [quiet, setQuiet] = useState(false);

  useEffect(() => {
    setQuiet(false);
    if (!tracking) return;
    const since = lastReportedAt ?? Date.now();
    const timer = setTimeout(
      () => setQuiet(true),
      Math.max(0, since + QUIET_MS - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [tracking, lastReportedAt]);

  if (!tracking) return null;
  if (blocked) return "location";
  return quiet ? "connection" : null;
}
