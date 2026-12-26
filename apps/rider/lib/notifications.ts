import type * as Notifications from "expo-notifications";
import { router } from "expo-router";

const SCREENS: Record<string, string> = {
  // Requests are answered, and deliveries carried out, on the home screen.
  "active-delivery": "/(root)/(tabs)/dashboard",
  dashboard: "/(root)/(tabs)/dashboard",
  earnings: "/(root)/(tabs)/earnings",
  profile: "/(root)/(tabs)/profile",
  referrals: "/(root)/profile/referrals",
};

/** Opens the screen a notification is about, from the list or from a push. */
export function openNotification(data?: Record<string, unknown> | null): void {
  const screen = String(data?.screen ?? "");
  if (screen === "chat" && data?.orderId) {
    router.push(`/chat?orderId=${data.orderId}` as any);
  } else if (SCREENS[screen]) {
    router.navigate(SCREENS[screen] as any);
  } else if (data?.orderId) {
    router.push({ pathname: "/(root)/orders/[id]", params: { id: data.orderId } } as any);
  }
}

export function handleNotificationResponse(
  response: Notifications.NotificationResponse
): void {
  openNotification(response.notification.request.content.data);
}
