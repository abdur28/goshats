import {
  continueWithoutScreens,
  reportStillHere,
  syncTracking,
  type TrackingSession,
} from "@/lib/location-task";
import { useAuthStore } from "@/store/auth-store";
import { useDeliveryStore } from "@/store/delivery-store";
import { updateRider } from "@goshats/firebase";
import { useEffect } from "react";
import { AppState } from "react-native";

/**
 * Shares the rider's location while they are online or have a delivery, and
 * stops when they are neither. Mounted once, in the signed-in layout.
 *
 * Nothing in the app decides that a rider has gone quiet: a phone that has lost
 * its network cannot report that. riderPresenceSweep on the server does.
 */
export function useRiderTracking() {
  const uid = useAuthStore((s) => s.user?.uid);
  const approved = useAuthStore((s) => s.riderProfile?.status === "approved");
  const online = useAuthStore(
    (s) => !!(s.riderProfile?.wantsOnline ?? s.riderProfile?.isOnline),
  );
  const visible = useAuthStore((s) => !!s.riderProfile?.isOnline);
  const orderId = useDeliveryStore((s) => s.activeOrder?.id ?? null);

  useEffect(() => {
    const session: TrackingSession | null =
      uid && approved && (online || orderId) ? { uid, online, orderId } : null;

    void syncTracking(session);
    if (!session) return;

    const timer = setInterval(() => reportStillHere(), 20_000);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      void syncTracking(session);
      // Don't leave the rider hidden until the next fix after a long absence.
      reportStillHere(10_000);
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [uid, approved, online, orderId]);

  // First launch after updating from an app that only had `isOnline`.
  const needsUpgrade = useAuthStore(
    (s) => !!s.riderProfile && s.riderProfile.wantsOnline === undefined,
  );
  useEffect(() => {
    if (uid && approved && needsUpgrade) {
      updateRider(uid, { wantsOnline: online }).catch(() => {});
    }
    // Only the value at that first moment counts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, approved, needsUpgrade]);

  useEffect(() => continueWithoutScreens, []);

  // A report that was stuck without network can land just after the server
  // switched the rider off, leaving them visible but not working.
  useEffect(() => {
    if (uid && !online && visible) {
      updateRider(uid, { isOnline: false }).catch(() => {});
    }
  }, [uid, online, visible]);
}
