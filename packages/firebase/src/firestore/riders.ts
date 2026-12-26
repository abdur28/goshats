import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  onSnapshot,
  query,
  collection,
  where,
  getDocs,
  orderBy,
  writeBatch,
  serverTimestamp,
  GeoPoint,
  type Unsubscribe,
} from "firebase/firestore";
import {
  geohashForLocation,
  geohashQueryBounds,
  distanceBetween,
} from "geofire-common";
import { db } from "../config";
import type { Rider, RiderProfile } from "@goshats/types";

export async function getRider(uid: string): Promise<Rider | null> {
  const snap = await getDoc(doc(db, "riders", uid));
  if (!snap.exists()) return null;
  return { uid: snap.id, ...snap.data() } as Rider;
}

export async function createRider(
  uid: string,
  data: Omit<Rider, "uid" | "createdAt" | "updatedAt">
): Promise<void> {
  await setDoc(
    doc(db, "riders", uid),
    {
      ...data,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );
}

export async function updateRider(
  uid: string,
  data: Partial<Rider>
): Promise<void> {
  await updateDoc(doc(db, "riders", uid), {
    ...data,
    updatedAt: serverTimestamp(),
  });
}

/** What customers may see of a rider. */
export async function getRiderProfile(uid: string): Promise<RiderProfile | null> {
  const snap = await getDoc(doc(db, "riderProfiles", uid));
  return snap.exists() ? ({ ...snap.data(), uid: snap.id } as RiderProfile) : null;
}

export function listenToRiderProfile(
  uid: string,
  callback: (rider: RiderProfile | null) => void
): Unsubscribe {
  return onSnapshot(doc(db, "riderProfiles", uid), (snap) =>
    callback(snap.exists() ? ({ ...snap.data(), uid: snap.id } as RiderProfile) : null)
  );
}

export async function getNearbyRiders(
  latitude: number,
  longitude: number,
  radiusKm: number
): Promise<RiderProfile[]> {
  const center: [number, number] = [latitude, longitude];
  const radiusM = radiusKm * 1000;
  const bounds = geohashQueryBounds(center, radiusM);

  const snaps = await Promise.all(
    bounds.map((b) =>
      getDocs(
        query(
          collection(db, "riderProfiles"),
          where("isOnline", "==", true),
          where("isAvailable", "==", true),
          where("status", "==", "approved"),
          orderBy("geohash"),
          where("geohash", ">=", b[0]),
          where("geohash", "<=", b[1])
        )
      )
    )
  );

  const riders = new Map<string, RiderProfile>();
  for (const d of snaps.flatMap((s) => s.docs)) {
    const rider = { uid: d.id, ...d.data() } as RiderProfile;
    if (!rider.currentLocation) continue;
    const { latitude: lat, longitude: lng } = rider.currentLocation;
    if (distanceBetween([lat, lng], center) <= radiusKm) riders.set(rider.uid, rider);
  }
  return [...riders.values()];
}

export interface RiderReport {
  uid: string;
  /** Whether customers may book the rider: false when only finishing a delivery. */
  isOnline: boolean;
  /** Left out when there is no trustworthy fix; the report still says "I'm here". */
  position?: {
    latitude: number;
    longitude: number;
    headingDegrees: number;
    speedKmh: number;
  };
  /** The delivery whose customer is watching, if any. */
  orderId?: string | null;
}

/**
 * The rider app's regular "I'm here": refreshes lastSeenAt and, with a position,
 * the rider's place on the map and the customer's live tracking.
 */
export async function reportRider({
  uid,
  isOnline,
  position,
  orderId,
}: RiderReport): Promise<void> {
  const batch = writeBatch(db);
  batch.update(doc(db, "riders", uid), {
    isOnline,
    lastSeenAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...(position && {
      currentLocation: new GeoPoint(position.latitude, position.longitude),
      geohash: geohashForLocation([position.latitude, position.longitude]),
    }),
  });
  if (position && orderId) {
    batch.set(doc(collection(db, "orders", orderId, "tracking")), {
      location: { latitude: position.latitude, longitude: position.longitude },
      headingDegrees: position.headingDegrees,
      speedKmh: position.speedKmh,
      timestamp: serverTimestamp(),
    });
  }
  await batch.commit();
}

/**
 * Records the rider's own choice to work or stop. While they are on a delivery
 * they must not become bookable, whatever the switch says.
 */
export async function setRiderOnline(
  uid: string,
  online: boolean,
  onDelivery = false
): Promise<void> {
  await updateDoc(doc(db, "riders", uid), {
    wantsOnline: online,
    isOnline: online,
    isAvailable: online && !onDelivery,
    offlineReason: null,
    ...(online && { lastSeenAt: serverTimestamp() }),
    updatedAt: serverTimestamp(),
  });
}

export function listenToRider(
  uid: string,
  callback: (rider: Rider | null) => void
): Unsubscribe {
  return onSnapshot(doc(db, "riders", uid), (snap) => {
    if (!snap.exists()) {
      callback(null);
      return;
    }
    callback({ uid: snap.id, ...snap.data() } as Rider);
  });
}
