import React, {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import {
  addBeforeSignOut,
  removeFcmToken,
  requestNotificationPermission,
  saveFcmToken,
  setUnreadBadge,
  listenToNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  deleteNotification,
  setupNotificationHandler,
  addNotificationResponseListener,
} from "@goshats/firebase";
import type { AppNotification } from "@goshats/types";
import { useAuthStore } from "@/store/auth-store";
import { handleNotificationResponse } from "@/lib/notifications";

interface NotificationContextType {
  notifications: AppNotification[];
  unreadCount: number;
  markRead: (id: string) => Promise<void>;
  markAllRead: () => Promise<void>;
  removeNotification: (id: string) => Promise<void>;
}

const NotificationContext = createContext<NotificationContextType | undefined>(
  undefined
);

export function NotificationProvider({ children }: { children: ReactNode }) {
  const { user, isAuthenticated } = useAuthStore();
  const profileUid = useAuthStore((s) => s.riderProfile?.uid);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);

  useEffect(() => {
    setupNotificationHandler();
  }, []);

  useEffect(() => {
    // There is nowhere to save this phone before the profile exists.
    if (!profileUid) return;
    let savedToken: string | null = null;

    (async () => {
      try {
        const token = await requestNotificationPermission();
        if (token) {
          savedToken = token;
          await saveFcmToken(profileUid, token, "riders");
        }
      } catch {
        // Push notifications unavailable (e.g. Expo Go on iOS)
      }
    })();

    // This phone must not show the account's deliveries once logged out.
    return addBeforeSignOut(async () => {
      if (savedToken) await removeFcmToken(profileUid, savedToken, "riders");
    });
  }, [profileUid]);

  useEffect(() => {
    if (!isAuthenticated || !user) return;

    const unsubscribe = listenToNotifications(
      "riders",
      user.uid,
      setNotifications
    );

    const subscription = addNotificationResponseListener(
      handleNotificationResponse
    );

    return () => {
      unsubscribe();
      subscription.remove();
    };
  }, [isAuthenticated, user]);

  const unreadCount = notifications.filter((n) => !n.isRead).length;

  useEffect(() => setUnreadBadge(unreadCount), [unreadCount]);

  const markRead = async (id: string) => {
    if (!user) return;
    await markNotificationRead("riders", user.uid, id);
  };

  const markAllRead = async () => {
    if (!user) return;
    await markAllNotificationsRead("riders", user.uid);
  };

  const removeNotification = async (id: string) => {
    if (!user) return;
    await deleteNotification("riders", user.uid, id);
  };

  return (
    <NotificationContext.Provider
      value={{
        notifications,
        unreadCount,
        markRead,
        markAllRead,
        removeNotification,
      }}
    >
      {children}
    </NotificationContext.Provider>
  );
}

export function useNotificationContext() {
  const context = useContext(NotificationContext);
  if (!context) {
    throw new Error(
      "useNotificationContext must be used within a NotificationProvider"
    );
  }
  return context;
}
