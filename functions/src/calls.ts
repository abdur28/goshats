import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "crypto";
import { logger } from "firebase-functions";
import { onCall, onRequest, HttpsError } from "firebase-functions/v2/https";
import admin, { firestore } from "./admin";
import { sendVoipPush } from "./apns";

/**
 * In-app voice calls between the customer and the rider of one live delivery.
 *
 *   calls/{callId}      — one per call; both parties may read it, nobody but
 *                         the server may write it
 *   callDevices/{uid}   — the phone that rings for this account (server-only:
 *                         anyone holding a token could make that phone ring)
 *
 * The audio itself goes through LiveKit. The room is named after the call, and
 * a LiveKit token is only ever issued to the two people on that order.
 */

// Sent to the app with every token, so moving to our own LiveKit server is a
// change here and not a new app release.
const LIVEKIT_URL = "wss://goshats-swim4h00.livekit.cloud";
const LIVEKIT_SECRETS = ["LIVEKIT_API_KEY", "LIVEKIT_API_SECRET"];

const ACTIVE_ORDER_STATUSES = ["accepted", "arrived_pickup", "picked_up", "in_transit"];
/** The app stops ringing after 45s; this adds room for a slow network. */
const RING_WINDOW_MS = 60 * 1000;
const PUSH_TTL_MS = 40 * 1000;
/** Only limits joining. A call that is already connected is not cut off. */
const TOKEN_TTL_SECONDS = 10 * 60;
const IOS_BUNDLE_IDS = { customer: "com.goshats.customer", rider: "com.goshats.rider" };
/** The app was removed from that phone, so it can no longer ring. */
const DEAD_TOKEN_CODES = ["messaging/registration-token-not-registered", "apns/unregistered"];
const MAX_CALLS_PER_WINDOW = 10;
const CALL_WINDOW_MS = 10 * 60 * 1000;

type CallStatus = "ringing" | "accepted" | "ended" | "declined" | "cancelled" | "missed" | "failed";

const calls = () => firestore.collection("calls");
const devices = () => firestore.collection("callDevices");
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const isLive = (status: unknown) => status === "ringing" || status === "accepted";
const now = () => admin.firestore.FieldValue.serverTimestamp();

function requireUid(auth: { uid: string } | undefined): string {
  if (!auth) throw new HttpsError("unauthenticated", "You must be logged in.");
  return auth.uid;
}

function requireId(value: unknown, name: string): string {
  if (typeof value !== "string" || !/^[\w-]{1,128}$/.test(value)) {
    throw new HttpsError("invalid-argument", `${name} is missing.`);
  }
  return value;
}

/** LiveKit access token: microphone only, this room only. */
function liveKitToken(callId: string, uid: string): string {
  const key = process.env.LIVEKIT_API_KEY?.trim();
  const secret = process.env.LIVEKIT_API_SECRET?.trim();
  if (!key || !secret) {
    logger.error("LiveKit keys are not configured");
    throw new HttpsError("internal", "Calls are not available right now.");
  }
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const issuedAt = Math.floor(Date.now() / 1000);
  const body = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({
    iss: key,
    sub: uid,
    nbf: issuedAt - 10,
    exp: issuedAt + TOKEN_TTL_SECONDS,
    video: {
      room: callId,
      roomJoin: true,
      canPublish: true,
      canPublishSources: ["microphone"],
      canPublishData: false,
      canSubscribe: true,
    },
  })}`;
  return `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
}

const connection = (callId: string, uid: string) => ({
  callId,
  url: LIVEKIT_URL,
  token: liveKitToken(callId, uid),
});

async function personName(role: "customer" | "rider", uid: string) {
  const snap = await firestore.collection(role === "rider" ? "riders" : "users").doc(uid).get();
  const data = snap.data();
  const name = [data?.otherName, data?.surname].filter(Boolean).join(" ").trim();
  return name || (role === "rider" ? "Your rider" : "Your customer");
}

// ── Reaching the other phone ────────────────────────────────────────────────

async function pushToDevice(
  callee: { uid: string; role: "customer" | "rider" },
  type: "incomingCall" | "callEnded",
  payload: object
) {
  const { uid } = callee;
  const ref = devices().doc(uid);
  const device = (await ref.get()).data();
  if (!device) return false;
  const event = { eventId: randomUUID(), ...payload };

  try {
    if (device.type === "APNS_VOIP") {
      // iOS shows a new call for every call push, even one meant to end a call.
      // The iPhone app follows the call itself and stops ringing on its own.
      if (type === "callEnded") return false;
      await sendVoipPush({
        token: device.token,
        bundleId: IOS_BUNDLE_IDS[callee.role],
        ttlMs: PUSH_TTL_MS,
        payload: { [type]: event },
      });
      return true;
    }
    await admin.messaging().send({
      token: device.token,
      // Data only: the phone's call screen draws this, not a notification.
      data: { messageType: type, [type]: JSON.stringify(event) },
      android: { priority: "high", ttl: PUSH_TTL_MS },
    });
    return true;
  } catch (error: any) {
    logger.warn("Call push failed", { uid, type, code: error?.code });
    if (DEAD_TOKEN_CODES.includes(error?.code)) {
      // Only if it is still the token that failed; the phone may have just
      // registered a new one.
      await firestore.runTransaction(async (tx) => {
        const latest = await tx.get(ref);
        if (latest.data()?.token === device.token) tx.delete(ref);
      });
    }
    return false;
  }
}

/**
 * Saves the phone that should ring for the signed-in account, or forgets it
 * when `remove` is set. Signing in elsewhere replaces it: one account, one
 * ringing phone.
 */
export const registerCallDevice = onCall(async (request) => {
  const uid = requireUid(request.auth);
  const { token, type, remove } = request.data ?? {};
  if (typeof token !== "string" || token.length < 20 || token.length > 4096) {
    throw new HttpsError("invalid-argument", "Device token is missing.");
  }

  const ref = devices().doc(uid);
  if (remove === true) {
    await firestore.runTransaction(async (tx) => {
      const current = await tx.get(ref);
      // Signing out on an old phone must not silence the new one.
      if (current.data()?.token === token) tx.delete(ref);
    });
    return { ok: true };
  }

  if (type !== "FCM" && type !== "APNS_VOIP") {
    throw new HttpsError("invalid-argument", "Unknown device type.");
  }
  // It becomes part of the address we call at Apple, so nothing else may pass.
  if (type === "APNS_VOIP" && !/^[0-9a-f]{64,200}$/i.test(token)) {
    throw new HttpsError("invalid-argument", "Device token is not valid.");
  }
  // A phone belongs to whoever signed in on it last. Without this, calls for
  // the previous account would ring on it.
  const others = await devices().where("token", "==", token).get();
  const batch = firestore.batch();
  others.docs.filter((d) => d.id !== uid).forEach((d) => batch.delete(d.ref));
  batch.set(ref, { token, type, updatedAt: now() });
  await batch.commit();
  return { ok: true };
});

// ── The call ────────────────────────────────────────────────────────────────

/** Rings the other person on an active delivery. */
export const startCall = onCall({ secrets: [...LIVEKIT_SECRETS, "APNS_KEY"] }, async (request) => {
  const uid = requireUid(request.auth);
  const orderId = requireId(request.data?.orderId, "Order");

  const order = (await firestore.collection("orders").doc(orderId).get()).data();
  const callerRole = order?.customerId === uid ? "customer" : order?.riderId === uid ? "rider" : null;
  if (!order || !callerRole) throw new HttpsError("not-found", "Order not found.");
  if (!ACTIVE_ORDER_STATUSES.includes(order.status) || !order.riderId || !order.customerId) {
    throw new HttpsError("failed-precondition", "Calls are only available during a delivery.");
  }

  const calleeRole = callerRole === "customer" ? "rider" : "customer";
  const calleeId: string = callerRole === "customer" ? order.riderId : order.customerId;
  const callee = { uid: calleeId, role: calleeRole } as const;

  const device = (await devices().doc(calleeId).get()).data();
  if (!device) {
    throw new HttpsError("unavailable", "They can't be reached in the app. Try a phone call.");
  }

  const [callerName, calleeName] = await Promise.all([
    personName(callerRole, uid),
    personName(calleeRole, calleeId),
  ]);
  const declineKey = randomBytes(24).toString("hex");
  const ref = calls().doc();
  // Built before anything is written, so a missing key fails cleanly.
  const caller = connection(ref.id, uid);

  const stillRinging = await firestore.runTransaction(async (tx) => {
    const previous = await tx.get(calls().where("orderId", "==", orderId));
    let recent = 0;
    const abandoned: admin.firestore.QueryDocumentSnapshot[] = [];

    for (const doc of previous.docs) {
      const call = doc.data();
      const age = Date.now() - (call.createdAt?.toMillis() ?? 0);
      if (call.callerId === uid && age < CALL_WINDOW_MS) recent++;
      if (!isLive(call.status)) continue;
      if (call.status === "ringing" && age < RING_WINDOW_MS && call.callerId !== uid) {
        throw new HttpsError("aborted", "They are calling you right now.");
      }
      // Starting a new call means the old one is over, even if a phone died
      // before it could say so.
      abandoned.push(doc);
    }
    if (recent >= MAX_CALLS_PER_WINDOW) {
      throw new HttpsError("resource-exhausted", "Too many calls. Please wait a few minutes.");
    }

    abandoned.forEach((old) => tx.update(old.ref, { status: "ended", endedAt: now() }));
    tx.set(ref, {
      orderId,
      callerId: uid,
      callerRole,
      calleeId,
      status: "ringing" as CallStatus,
      declineKeyHash: sha(declineKey),
      createdAt: now(),
    });
    return abandoned.filter((old) => old.data().status === "ringing").map((old) => old.id);
  });

  // The phone ignores a new call while an earlier one is still ringing on it.
  for (const serverCallId of stillRinging) {
    await pushToDevice(callee, "callEnded", { serverCallId, reason: "remoteEnded" });
  }

  const reached = await pushToDevice(callee, "incomingCall", {
    serverCallId: ref.id,
    hasVideo: false,
    startedAt: new Date().toISOString(),
    caller: { id: uid, displayName: callerName },
    // Lets a phone decline while the app is closed and nobody is signed in to
    // speak for it. Good for this one call only.
    metadata: { orderId, declineKey },
  });
  if (!reached) {
    await ref.update({ status: "failed", endedAt: now() });
    throw new HttpsError("unavailable", "They can't be reached in the app. Try a phone call.");
  }

  return { ...caller, calleeId, calleeName };
});

/** Answers a call. Safe to repeat while the call is still up. */
export const joinCall = onCall({ secrets: LIVEKIT_SECRETS }, async (request) => {
  const uid = requireUid(request.auth);
  const callId = requireId(request.data?.callId, "Call");
  const ref = calls().doc(callId);

  await firestore.runTransaction(async (tx) => {
    const call = (await tx.get(ref)).data();
    if (!call || call.calleeId !== uid) throw new HttpsError("not-found", "Call not found.");
    if (call.status === "accepted") return;
    const age = Date.now() - (call.createdAt?.toMillis() ?? 0);
    if (call.status !== "ringing" || age > RING_WINDOW_MS) {
      throw new HttpsError("failed-precondition", "This call has ended.");
    }
    tx.update(ref, { status: "accepted" as CallStatus, acceptedAt: now() });
  });

  return connection(callId, uid);
});

/** Moves a live call to its final state. Returns null if it was already over. */
async function finishCall(callId: string, by: "caller" | "callee", unanswered: boolean) {
  const ref = calls().doc(callId);
  return firestore.runTransaction(async (tx) => {
    const call = (await tx.get(ref)).data();
    if (!call || !isLive(call.status)) return null;
    const wasRinging = call.status === "ringing";
    let status: CallStatus = "ended";
    if (wasRinging) status = unanswered ? "missed" : by === "callee" ? "declined" : "cancelled";
    tx.update(ref, { status, endedAt: now() });
    return {
      callee: {
        uid: call.calleeId as string,
        role: call.callerRole === "customer" ? ("rider" as const) : ("customer" as const),
      },
      wasRinging,
    };
  });
}

/** Hangs up, declines, or gives up waiting — whichever fits the call's state. */
export const endCall = onCall(async (request) => {
  const uid = requireUid(request.auth);
  const callId = requireId(request.data?.callId, "Call");
  const call = (await calls().doc(callId).get()).data();
  if (!call || (call.callerId !== uid && call.calleeId !== uid)) {
    throw new HttpsError("not-found", "Call not found.");
  }

  const by = call.callerId === uid ? "caller" : "callee";
  const finished = await finishCall(callId, by, request.data?.unanswered === true);
  // Stop the other phone ringing. Its app may be closed, so only a push can.
  if (finished?.wasRinging && by === "caller") {
    await pushToDevice(finished.callee, "callEnded", {
      serverCallId: callId,
      reason: "remoteEnded",
    });
  }
  return { ok: true };
});

/**
 * Decline sent by Android itself when the app is closed. There is no signed-in
 * user at that point, so the one-time key from the call push is the proof.
 */
export const declineCall = onRequest(async (req, res) => {
  const { callId, declineKey, unanswered } = req.body ?? {};
  if (
    req.method !== "POST" ||
    typeof callId !== "string" ||
    !/^[\w-]{1,128}$/.test(callId) ||
    typeof declineKey !== "string"
  ) {
    res.status(400).send();
    return;
  }
  const expected = (await calls().doc(callId).get()).data()?.declineKeyHash;
  if (
    typeof expected !== "string" ||
    !timingSafeEqual(Buffer.from(expected), Buffer.from(sha(declineKey)))
  ) {
    res.status(403).send();
    return;
  }
  await finishCall(callId, "callee", unanswered === true);
  res.status(204).send();
});
