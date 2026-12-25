import { NotificationProvider } from "@/context/NotificationContext";
import { useActiveOrder } from "@/hooks/use-active-order";
import { useRiderTracking } from "@/hooks/use-rider-tracking";
import { getSessionId } from "@/lib/session-id";
import { useAuthStore } from "@/store/auth-store";
import { CallHost } from "@goshats/calls";
import { listenToRider, signOutUser } from "@goshats/firebase";
import type { Rider } from "@goshats/types";
import { Redirect, Stack } from "expo-router";
import { useEffect } from "react";

/** Everything about the rider except what changes with every location report. */
function profileKey(rider: Rider): string {
  const { currentLocation, geohash, lastSeenAt, updatedAt, ...rest } = rider;
  return JSON.stringify(rest);
}

export default function RootGroupLayout() {
  const { isAuthenticated, authInitialized, riderProfile, user, setRiderProfile, clearAuth } =
    useAuthStore();
  // Active-order subscription mounts here (not dashboard) so the delivery store
  // is populated immediately on launch, on whichever screen the app opens.
  useActiveOrder();
  useRiderTracking();

  // Live rider-profile listener: keeps local store in sync with Firestore
  // (e.g. the server taking the rider offline, isAvailable lifecycle, admin
  // status changes). Also enforces single-device sessions: if the
  // activeDeviceId field stops matching this session, sign out.
  useEffect(() => {
    if (!user?.uid) return;
    const ourSessionId = getSessionId();
    let lastShown = "";
    const unsubscribe = listenToRider(user.uid, async (rider) => {
      if (!rider) return;

      // Single-device enforcement
      if (
        rider.activeDeviceId &&
        rider.activeDeviceId !== ourSessionId
      ) {
        await signOutUser().catch(() => {});
        clearAuth();
        return;
      }

      // The rider's own location reports come back through this listener every
      // few seconds. No screen shows them, so don't redraw the app for them.
      const shown = profileKey(rider);
      if (shown === lastShown && useAuthStore.getState().riderProfile) return;
      lastShown = shown;
      setRiderProfile(rider);
    });
    return () => unsubscribe();
  }, [user?.uid, setRiderProfile, clearAuth]);

  if (!authInitialized) return null;

  if (!isAuthenticated) {
    return <Redirect href="/(auth)/welcome" />;
  }

  if (riderProfile?.status === "pending" || riderProfile?.status === "suspended") {
    return <Redirect href="/(auth)/pending-approval" />;
  }

  return (
    <NotificationProvider>
      <Stack screenOptions={{ headerShown: false }}>
        <Stack.Screen name="(tabs)" options={{ gestureEnabled: false }} />
        <Stack.Screen
          name="profile"
          options={{ animation: "slide_from_right" }}
        />
        <Stack.Screen
          name="chat"
          options={{ animation: "slide_from_right" }}
        />
      </Stack>
      <CallHost />
    </NotificationProvider>
  );
}
