import * as Notifications from "expo-notifications";
import * as Device from "expo-device";
import { Platform } from "react-native";
import { doc, updateDoc, arrayUnion, arrayRemove } from "firebase/firestore";
import { db } from "./config";

export async function requestNotificationPermission(): Promise<string | null> {
  if (!Device.isDevice) {
    console.warn("Push notifications require a physical device");
    return null;
  }

  const { status: existingStatus } =
    await Notifications.getPermissionsAsync();

  let finalStatus = existingStatus;
  if (existingStatus !== "granted") {
    const { status } = await Notifications.requestPermissionsAsync();
    finalStatus = status;
  }

  if (finalStatus !== "granted") {
    return null;
  }

  if (Platform.OS === "android") {
    await Notifications.setNotificationChannelAsync("default", {
      name: "Default",
      importance: Notifications.AndroidImportance.HIGH,
      vibrationPattern: [0, 250, 250, 250],
    });
  }

  const tokenData = await Notifications.getExpoPushTokenAsync();
  return tokenData.data;
}

export async function saveFcmToken(
  uid: string,
  token: string,
  collectionName: "users" | "riders"
): Promise<void> {
  await updateDoc(doc(db, collectionName, uid), {
    fcmTokens: arrayUnion(token),
  });
}

export async function removeFcmToken(
  uid: string,
  token: string,
  collectionName: "users" | "riders"
): Promise<void> {
  await updateDoc(doc(db, collectionName, uid), {
    fcmTokens: arrayRemove(token),
  });
}

export function setupNotificationHandler(): void {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowAlert: true,
      shouldPlaySound: true,
      shouldSetBadge: true,
      shouldShowBanner: true,
      shouldShowList: true,
    }),
  });
}

/**
 * Also reports the notification that opened the app from closed: that tap
 * happens before anything is listening.
 */
export function addNotificationResponseListener(
  callback: (response: Notifications.NotificationResponse) => void
): Notifications.EventSubscription {
  const opened = Notifications.getLastNotificationResponse();
  if (opened) {
    Notifications.clearLastNotificationResponse();
    callback(opened);
  }
  return Notifications.addNotificationResponseReceivedListener((response) => {
    Notifications.clearLastNotificationResponse();
    callback(response);
  });
}

/** The number on the app icon. Pushes set it to 1; only the app can clear it. */
export function setUnreadBadge(count: number): void {
  Notifications.setBadgeCountAsync(count).catch(() => {});
}
