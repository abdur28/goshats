import { doc, getDoc, onSnapshot, type Unsubscribe } from "firebase/firestore";
import { db } from "../config";
import type { PricingSettings, AppSettings } from "@goshats/types";

export async function getPricingSettings(): Promise<PricingSettings> {
  const snap = await getDoc(doc(db, "settings", "pricing"));
  if (!snap.exists()) throw new Error("Pricing settings not found");
  return snap.data() as PricingSettings;
}

export async function getAppSettings(): Promise<AppSettings> {
  const snap = await getDoc(doc(db, "settings", "app"));
  if (!snap.exists()) throw new Error("App settings not found");
  return snap.data() as AppSettings;
}

/**
 * Emits `null` when settings/pricing is absent or unreadable. A missing doc
 * used to be swallowed silently, so every client went on quoting hardcoded
 * defaults while the server — which has no defaults — refused to price the
 * order at all, failing the charge for a fare the customer had been shown.
 */
/**
 * Emits `null` when settings/app is absent or unreadable, so callers can tell
 * "not loaded yet" from "loaded and maintenance is off" — treating a failed
 * read as `maintenanceMode: false` is the safe default, but the caller has to
 * be able to see the difference.
 */
export function listenToAppSettings(
  callback: (settings: AppSettings | null) => void
): Unsubscribe {
  return onSnapshot(
    doc(db, "settings", "app"),
    (snap) => callback(snap.exists() ? (snap.data() as AppSettings) : null),
    () => callback(null)
  );
}

export function listenToPricingSettings(
  callback: (settings: PricingSettings | null) => void
): Unsubscribe {
  return onSnapshot(
    doc(db, "settings", "pricing"),
    (snap) => callback(snap.exists() ? (snap.data() as PricingSettings) : null),
    () => callback(null)
  );
}
