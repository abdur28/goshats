import { useAuthStore } from "@/store/auth-store";
import { setRiderOnline, signOutUser } from "@goshats/firebase";
import { syncTracking } from "./location-task";

/**
 * Signs the rider out, taking them offline first: afterwards the app may no
 * longer write their record, and customers could book someone who has left.
 */
export async function signOutRider(): Promise<void> {
  const uid = useAuthStore.getState().user?.uid;
  await syncTracking(null);
  if (uid) {
    // Without a connection this would wait forever. The server takes over then.
    await Promise.race([
      setRiderOnline(uid, false).catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 4000)),
    ]);
  }
  await signOutUser();
}
