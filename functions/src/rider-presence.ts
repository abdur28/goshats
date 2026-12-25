import { logger } from "firebase-functions";
import { onValueWritten } from "firebase-functions/v2/database";
import { onSchedule } from "firebase-functions/v2/scheduler";
import admin, { firestore } from "./admin";
import { getPushTokens, sendToExpo, storeNotification } from "./utils";

/**
 * Two separate facts live on riders/{uid}:
 *
 *   wantsOnline  the rider's own choice, the switch in the app
 *   isOnline     whether customers can see them: wantsOnline AND the phone has
 *                been heard from lately. Customer queries filter on this.
 *
 * The rider app reports in with `lastSeenAt` at least once a minute, also with
 * the screen locked. One field used to mean both, so a locked phone or a short
 * network drop erased the rider's choice and silently took them off work.
 */

/** Hidden from customers after this long without contact. Undone by the next report. */
export const HIDE_AFTER_MS = 3 * 60 * 1000;
/** Switched off for good after this long; the rider is told and must switch back on. */
export const OFFLINE_AFTER_MS = 15 * 60 * 1000;

const ACTIVE_STATUSES = ["accepted", "arrived_pickup", "picked_up", "in_transit"];

export async function hasActiveDelivery(riderId: string): Promise<boolean> {
  const snap = await firestore
    .collection("orders")
    .where("riderId", "==", riderId)
    .where("status", "in", ACTIVE_STATUSES)
    .limit(1)
    .get();
  return !snap.empty;
}

async function notifyRider(
  uid: string,
  id: string,
  title: string,
  body: string
): Promise<void> {
  await storeNotification("riders", uid, {
    id,
    title,
    body,
    type: "system",
    data: { screen: "dashboard" },
  });
  const tokens = await getPushTokens("riders", uid);
  if (tokens.length > 0) {
    await sendToExpo(tokens, title, body, { screen: "dashboard", type: "system" });
  }
}

/**
 * Re-checks inside a transaction, so a report arriving while the sweep runs
 * always wins.
 */
async function updateIfStillSilent(
  ref: FirebaseFirestore.DocumentReference,
  flag: "isOnline" | "wantsOnline",
  cutoffMs: number,
  update: Record<string, unknown>
): Promise<boolean> {
  return firestore.runTransaction(async (tx) => {
    const data = (await tx.get(ref)).data();
    const seen = data?.lastSeenAt as FirebaseFirestore.Timestamp | undefined;
    if (!data?.[flag] || !seen || seen.toMillis() >= cutoffMs) return false;
    tx.update(ref, {
      ...update,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return true;
  });
}

export async function sweepSilentRiders(
  now = Date.now()
): Promise<{ hidden: number; switchedOff: number }> {
  const riders = firestore.collection("riders");
  const hideCutoff = now - HIDE_AFTER_MS;
  const offlineCutoff = now - OFFLINE_AFTER_MS;
  const at = (ms: number) => admin.firestore.Timestamp.fromMillis(ms);

  // Riders on versions before 1.3.0 have no lastSeenAt, so neither query
  // matches them; mirrorRiderPresence still looks after those.
  const [toHide, toSwitchOff] = await Promise.all([
    riders.where("isOnline", "==", true).where("lastSeenAt", "<", at(hideCutoff)).get(),
    riders.where("wantsOnline", "==", true).where("lastSeenAt", "<", at(offlineCutoff)).get(),
  ]);

  const settle = async (
    docs: FirebaseFirestore.QueryDocumentSnapshot[],
    work: (doc: FirebaseFirestore.QueryDocumentSnapshot) => Promise<boolean>
  ) => {
    const results = await Promise.allSettled(docs.map(work));
    results.forEach((r, i) => {
      if (r.status === "rejected") {
        logger.warn("sweepSilentRiders: rider failed", {
          uid: docs[i].id,
          error: String(r.reason),
        });
      }
    });
    return results.filter((r) => r.status === "fulfilled" && r.value).length;
  };

  const hidden = await settle(toHide.docs, async (doc) => {
    const changed = await updateIfStillSilent(doc.ref, "isOnline", hideCutoff, {
      isOnline: false,
    });
    // Mid-delivery the customer's map has just frozen, and only the rider can
    // fix that. Once per loss of contact, since isOnline is now false.
    if (changed && (await hasActiveDelivery(doc.id))) {
      await notifyRider(
        doc.id,
        `tracking_lost_${doc.id}_${now}`,
        "Your customer can't see you",
        "We lost your location during a delivery. Open GoShats Rider to share it again."
      );
    }
    return changed;
  });

  const switchedOff = await settle(toSwitchOff.docs, async (doc) => {
    // A delivery is never cut short by a dead battery or a bad network.
    if (await hasActiveDelivery(doc.id)) return false;
    const changed = await updateIfStillSilent(doc.ref, "wantsOnline", offlineCutoff, {
      wantsOnline: false,
      isOnline: false,
      offlineReason: "unreachable",
    });
    if (changed) {
      await notifyRider(
        doc.id,
        `offline_${doc.id}_${now}`,
        "You're now offline",
        "We couldn't reach your phone for 15 minutes. Open GoShats Rider and go online to get requests."
      );
    }
    return changed;
  });

  return { hidden, switchedOff };
}

export const riderPresenceSweep = onSchedule(
  { schedule: "every 1 minutes", timeZone: "Africa/Lagos", retryCount: 0 },
  async () => {
    const result = await sweepSilentRiders();
    if (result.hidden || result.switchedOff) {
      logger.info("riderPresenceSweep", result);
    }
  }
);

/**
 * Takes a rider off work after a request sat unanswered until it expired:
 * whoever booked them waited for nobody.
 */
export async function switchOffAfterMissedRequest(
  riderId: string,
  orderId: string
): Promise<boolean> {
  if (await hasActiveDelivery(riderId)) return false;

  const ref = firestore.collection("riders").doc(riderId);
  const changed = await firestore.runTransaction(async (tx) => {
    const data = (await tx.get(ref)).data();
    if (!data || !(data.wantsOnline ?? data.isOnline)) return false;
    tx.update(ref, {
      isOnline: false,
      offlineReason: "missed_request",
      // Only for apps that know the field: writing it for an older app would
      // stop mirrorRiderPresence from ever putting that rider back online.
      ...(data.wantsOnline === undefined ? {} : { wantsOnline: false }),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return true;
  });

  if (changed) {
    await notifyRider(
      riderId,
      `missed_request_${orderId}`,
      "You're now offline",
      "You missed a delivery request, so we stopped sending you new ones. Go online when you're ready."
    );
  }
  return changed;
}

/**
 * Rider apps before 1.3.0 only: mirrors their Realtime Database presence into
 * Firestore. Newer apps set `wantsOnline` and are handled by the sweep above.
 */
export const mirrorRiderPresence = onValueWritten(
  { ref: "/status/{uid}" },
  async (event) => {
    const uid = event.params.uid;

    try {
      const riderRef = firestore.collection("riders").doc(uid);
      const snap = await riderRef.get();
      if (!snap.exists) {
        logger.warn("mirrorRiderPresence: rider doc missing", { uid });
        return;
      }
      if (snap.data()?.wantsOnline !== undefined) return;

      // Events can arrive out of order, so act on what is true now rather than
      // on what this event says.
      const current = await event.data.after.ref.get();
      const isOnline = current.val()?.state === "online";
      if (snap.data()?.isOnline === isOnline) return;

      await riderRef.update({
        isOnline,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    } catch (err) {
      logger.warn("mirrorRiderPresence: failed to update rider doc", {
        uid,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
);
