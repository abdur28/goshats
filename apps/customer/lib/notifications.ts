import type * as Notifications from "expo-notifications";
import { router } from "expo-router";

/** Opens the screen a notification is about, from the list or from a push. */
export function openNotification(data?: Record<string, unknown> | null): void {
  if (data?.orderId && data.screen === "order") {
    router.push({ pathname: "/orders/[id]", params: { id: data.orderId } } as any);
  } else if (data?.orderId) {
    router.push(
      data.screen === "chat"
        ? ({
            pathname: "/(tracking)/chat",
            params: { orderId: data.orderId },
          } as any)
        : ({ pathname: "/(tracking)/[id]", params: { id: data.orderId } } as any),
    );
  } else if (data?.screen === "payments") {
    router.push("/(root)/settings/payments");
  } else if (data?.screen === "referrals") {
    router.push("/(root)/settings/referrals");
  }
}

export function handleNotificationResponse(
  response: Notifications.NotificationResponse
): void {
  openNotification(response.notification.request.content.data);
}
