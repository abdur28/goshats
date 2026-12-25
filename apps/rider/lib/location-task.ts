import { COLORS } from "@/constants/theme";
import { useLocationStore } from "@/store/location-store";
import { auth, db, getRider, reportRider } from "@goshats/firebase";
import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";
import { collection, getDocs, limit, query, where } from "firebase/firestore";
import { Platform } from "react-native";
import { LocationReporter, type TrackingMode } from "./location-reporter";
import { getSessionId } from "./session-id";

/**
 * The rider's location while they are online or on a delivery, also with the
 * screen locked or another app open (WhatsApp, Google Maps).
 *
 * Android keeps it alive with a visible notification, iOS with the location
 * background mode. Both are started by the rider with the app open, so neither
 * needs the "Always" location permission.
 */
export const LOCATION_TASK = "rider-location";

export const ACTIVE_ORDER_STATUSES = [
  "accepted",
  "arrived_pickup",
  "picked_up",
  "in_transit",
];

export interface TrackingSession {
  uid: string;
  /** The rider's own choice; false while only finishing a delivery. */
  online: boolean;
  orderId: string | null;
}

/** Without a screen nothing listens for changes, so ask the server this often. */
const HEADLESS_SESSION_MS = 2 * 60 * 1000;

let session: TrackingSession | null = null;
let headlessUntil: number | null = null;
/** Whether a screen was open since the app started, making this the rider's phone. */
let hadScreens = false;
let runningMode: TrackingMode | null = null;

const reporter = new LocationReporter(async (position) => {
  if (!session) return;
  await reportRider({
    uid: session.uid,
    isOnline: session.online,
    orderId: session.orderId,
    position,
  });
  useLocationStore.getState().setLastReportedAt(Date.now());
});

/** The app was started just for a location: ask the server what the rider is doing. */
async function findSession(): Promise<TrackingSession | null> {
  await auth.authStateReady();
  const uid = auth.currentUser?.uid;
  if (!uid) return null;

  const [rider, orders] = await Promise.all([
    getRider(uid),
    getDocs(
      query(
        collection(db, "orders"),
        where("riderId", "==", uid),
        where("status", "in", ACTIVE_ORDER_STATUSES),
        limit(1),
      ),
    ),
  ]);
  // Signed in on another phone since: two phones reporting would make the rider
  // jump between two places.
  if (hadScreens && rider?.activeDeviceId && rider.activeDeviceId !== getSessionId()) {
    return null;
  }
  const online = rider?.status === "approved" && !!(rider.wantsOnline ?? rider.isOnline);
  const orderId = orders.docs[0]?.id ?? null;
  return online || orderId ? { uid, online, orderId } : null;
}

TaskManager.defineTask<{ locations: Location.LocationObject[] }>(
  LOCATION_TASK,
  async ({ data, error }) => {
    const latest = data?.locations?.at(-1);
    if (error || !latest) return;

    if (!session || (headlessUntil && Date.now() > headlessUntil)) {
      try {
        const found = await findSession();
        // A screen may have opened while we were asking; it knows better.
        if (!session || headlessUntil) {
          session = found;
          headlessUntil = Date.now() + HEADLESS_SESSION_MS;
        }
      } catch {
        return; // No connection yet; the next location tries again.
      }
      if (!session) {
        await stopUpdates();
        return;
      }
      reporter.mode = session.orderId ? "delivery" : "idle";
    }

    const { latitude, longitude, accuracy, heading, speed } = latest.coords;
    useLocationStore.getState().setCurrentLocation(latitude, longitude);
    await reporter.push({
      latitude,
      longitude,
      accuracy,
      heading,
      speed,
      timestamp: latest.timestamp,
    });
  },
);

function updateOptions(mode: TrackingMode): Location.LocationTaskOptions {
  const delivering = mode === "delivery";
  return {
    accuracy: Location.Accuracy.High,
    timeInterval: delivering ? 4_000 : 20_000,
    distanceInterval: 0,
    // How often a locked phone may wake us; in the open app the reporter does
    // the pacing.
    deferredUpdatesInterval: delivering ? 3_000 : 15_000,
    activityType: delivering
      ? Location.ActivityType.AutomotiveNavigation
      : Location.ActivityType.OtherNavigation,
    // Otherwise iOS stops at the first long wait and never starts again.
    pausesUpdatesAutomatically: false,
    showsBackgroundLocationIndicator: true,
    foregroundService: {
      notificationTitle: delivering ? "Delivery in progress" : "You're online",
      notificationBody: delivering
        ? "Your customer can follow you on the map."
        : "Customers nearby can see and book you.",
      notificationColor: COLORS.primary,
    },
  };
}

async function stopUpdates(): Promise<void> {
  runningMode = null;
  if (await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK)) {
    await Location.stopLocationUpdatesAsync(LOCATION_TASK);
  }
}

async function apply(next: TrackingSession | null): Promise<void> {
  const newRider = next?.uid !== session?.uid || headlessUntil !== null;
  session = next;
  headlessUntil = null;
  hadScreens = true;
  if (newRider) {
    reporter.reset();
    useLocationStore.getState().setLastReportedAt(null);
  }

  if (!next) {
    await stopUpdates();
    return;
  }

  const mode: TrackingMode = next.orderId ? "delivery" : "idle";
  reporter.mode = mode;

  const { granted } = await Location.getForegroundPermissionsAsync();
  const working = granted && (await Location.hasServicesEnabledAsync());
  useLocationStore.getState().setLocationBlocked(!working);
  if (!working) {
    runningMode = null;
    return;
  }

  if (runningMode !== mode || !(await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK))) {
    await Location.startLocationUpdatesAsync(LOCATION_TASK, updateOptions(mode));
    runningMode = mode;
  }
}

let queue: Promise<void> = Promise.resolve();

/**
 * Makes tracking match the session, starting, switching or stopping as needed.
 * Safe to call again at any time; the app does so whenever it is opened, since
 * Android refuses to start tracking from the background.
 */
export function syncTracking(next: TrackingSession | null): Promise<void> {
  if (Platform.OS === "web") return Promise.resolve();
  queue = queue
    .then(() => apply(next))
    .catch((error) => {
      if (__DEV__) console.warn("Location tracking did not start:", error);
    });
  return queue;
}

/**
 * The screens are gone but the rider is still working: swiping the app away on
 * Android closes them while this code runs on. Only signing out or going
 * offline ends tracking.
 */
export function continueWithoutScreens(): void {
  if (session) headlessUntil = Date.now() + HEADLESS_SESSION_MS;
}

/** "Still here" for moments without new fixes, like a phone resting indoors. */
export function reportStillHere(minGapMs?: number): void {
  if (session) void reporter.tick(minGapMs);
}
