import { useAuthStore } from "@/store/auth-store";
import { Redirect, Stack, useSegments } from "expo-router";

export default function AuthLayout() {
  const { isAuthenticated, authInitialized, riderProfile } = useAuthStore();
  const screen = (useSegments() as string[])[1];
  const isWaiting =
    riderProfile?.status === "pending" || riderProfile?.status === "suspended";

  if (authInitialized && isAuthenticated) {
    if (!isWaiting) return <Redirect href="/(root)/(tabs)/dashboard" />;
    // Not when already there: that would redirect forever.
    if (screen !== "pending-approval" && screen !== "documents") {
      return <Redirect href="/(auth)/pending-approval" />;
    }
  }

  return (
    <Stack
      screenOptions={{
        headerShown: false,
        animation: "slide_from_right",
      }}
    />
  );
}
