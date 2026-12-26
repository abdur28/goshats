import { NotificationProvider } from "@/context/NotificationContext";
import { useActiveOrder } from "@/hooks/use-active-order";
import { useAuthStore } from "@/store/auth-store";
import { signOutGoogle } from "@/lib/google-auth";
import { CallHost } from "@goshats/calls";
import { listenToUser, signOutUser } from "@goshats/firebase";
import { Redirect, Stack } from "expo-router";
import { useEffect } from "react";

function ActiveOrderListener() {
  useActiveOrder();
  return null;
}

/** Credits, details changed elsewhere, or a suspension apply straight away. */
function ProfileListener() {
  const uid = useAuthStore((s) => s.user?.uid);

  useEffect(() => {
    if (!uid) return;
    return listenToUser(uid, async (profile) => {
      if (!profile) return;
      const store = useAuthStore.getState();
      if (profile.status === "active") {
        store.setUserProfile(profile);
        return;
      }
      await signOutUser().catch(() => {});
      await signOutGoogle();
      store.clearAuth();
      store.setError("account_suspended");
    });
  }, [uid]);
  return null;
}

export default function RootGroupLayout() {
  const { isAuthenticated, authInitialized } = useAuthStore();

  if (!authInitialized) return null;

  if (!isAuthenticated) {
    return <Redirect href="/(auth)/welcome" />;
  }

  return (
    <NotificationProvider>
      <ProfileListener />
      <ActiveOrderListener />
      <Stack screenOptions={{ headerShown: false }}>
        <Stack.Screen name="(tabs)" options={{ gestureEnabled: false }} />
        <Stack.Screen
          name="settings"
          options={{ animation: "slide_from_right" }}
        />
        <Stack.Screen
          name="(booking)"
          options={{ animation: "slide_from_bottom", gestureEnabled: false }}
        />
        <Stack.Screen
          name="(tracking)"
          options={{ animation: "slide_from_bottom", gestureEnabled: false }}
        />
        <Stack.Screen
          name="review/[id]"
          options={{ animation: "slide_from_bottom" }}
        />
      </Stack>
      <CallHost />
    </NotificationProvider>
  );
}
