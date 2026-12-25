import { createHash, randomInt } from "crypto";
import { logger } from "firebase-functions";
import { onCall, HttpsError } from "firebase-functions/v2/https";
import admin, { firestore } from "./admin";
import { getPayoutDestination } from "./payout-details";
import { storeNotification, sendToExpo, getPushTokens } from "./utils";

/**
 * Referrals, for customers and riders separately.
 *
 *   referralCodes/{CODE}     — who owns a code (server-only)
 *   referrals/{referredId}   — one per new account, keyed by the new account so
 *                              a person can only ever be referred once
 *   referralClaims/{hash}    — phone numbers and bank accounts already used to
 *                              earn a reward (server-only)
 *
 * Everything here is server-written. A client that could create a referral
 * could name any referrer it liked, and rider rewards are withdrawable cash.
 */

type OwnerType = "customer" | "rider";

const DEFAULT_REWARD_KOBO = 100000; // ₦1,000
export const RIDER_REQUIRED_TRIPS = 5;
const RIDER_WINDOW_DAYS = 30;
/** How long after signing up a code can still be entered. */
const ENTRY_WINDOW_DAYS = 30;
const MAX_RIDER_REWARDS_PER_MONTH = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

const collectionFor = (type: OwnerType) => (type === "rider" ? "riders" : "users");
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const normalizeCode = (value: unknown) =>
  typeof value === "string" ? value.toUpperCase().replace(/[^A-Z0-9]/g, "") : "";

async function getRewardKobo(type: OwnerType): Promise<number> {
  const snap = await firestore.collection("settings").doc("app").get();
  const field = type === "rider" ? "riderReferralRewardKobo" : "referralRewardKobo";
  // `??`, not `||`: an explicit 0 means the programme is switched off.
  const value = Number(snap.data()?.[field] ?? DEFAULT_REWARD_KOBO);
  return Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

async function loadCaller(uid: string) {
  const [rider, user] = await Promise.all([
    firestore.collection("riders").doc(uid).get(),
    firestore.collection("users").doc(uid).get(),
  ]);
  if (rider.exists) return { type: "rider" as OwnerType, profile: rider };
  if (user.exists) return { type: "customer" as OwnerType, profile: user };
  throw new HttpsError("failed-precondition", "Finish creating your account first.");
}

// ── Codes ───────────────────────────────────────────────────────────────────

function randomCode(name: string): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O or 1/I
  const prefix = name.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 4).padEnd(4, "X");
  return prefix + Array.from({ length: 4 }, () => chars[randomInt(chars.length)]).join("");
}

/**
 * Customer codes used to be generated in the app with no uniqueness check, so
 * an existing code is only adopted when nobody else holds it.
 */
async function ensureCode(
  uid: string,
  type: OwnerType,
  profile: admin.firestore.DocumentSnapshot
): Promise<string> {
  const codes = firestore.collection("referralCodes");
  const current = normalizeCode(profile.data()?.referralCode);

  if (current) {
    const owner = await codes.doc(current).get();
    if (owner.exists && owner.data()?.ownerId === uid) return current;
  }

  const heldBySomeoneElse = async (code: string) => {
    const holders = await firestore
      .collection("users")
      .where("referralCode", "==", code)
      .limit(2)
      .get();
    return holders.docs.some((d) => d.id !== uid);
  };

  for (let attempt = 0; attempt < 6; attempt++) {
    const code =
      attempt === 0 && current ? current : randomCode(String(profile.data()?.surname ?? ""));
    if (await heldBySomeoneElse(code)) continue;
    try {
      // create() fails if the code is taken, which is what makes it unique.
      await codes.doc(code).create({
        ownerId: uid,
        ownerType: type,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    } catch (error: any) {
      if (error?.code === 6) continue; // ALREADY_EXISTS
      throw error;
    }
    if (code !== profile.data()?.referralCode) {
      await profile.ref.update({ referralCode: code });
    }
    return code;
  }
  throw new HttpsError("unavailable", "Could not create your code. Please try again.");
}

async function findCodeOwner(
  code: string
): Promise<{ ownerId: string; ownerType: OwnerType } | null> {
  const snap = await firestore.collection("referralCodes").doc(code).get();
  if (snap.exists) {
    return snap.data() as { ownerId: string; ownerType: OwnerType };
  }
  // A customer who has not opened the referral page since codes moved to the
  // server. Two holders means we cannot tell whose it is, so nobody gets it.
  const legacy = await firestore
    .collection("users")
    .where("referralCode", "==", code)
    .limit(2)
    .get();
  return legacy.size === 1 ? { ownerId: legacy.docs[0].id, ownerType: "customer" } : null;
}

// ── Progress ────────────────────────────────────────────────────────────────

/**
 * Deliveries that count. Online-paid only: a cash order involves no money we
 * can see, so two people could "complete" any number of them for free.
 */
async function countPaidDeliveries(
  field: "riderId" | "customerId",
  uid: string,
  sinceMs = 0
): Promise<number> {
  const snap = await firestore
    .collection("orders")
    .where(field, "==", uid)
    .where("status", "==", "delivered")
    .where("paymentStatus", "==", "paid")
    .limit(100)
    .get();
  return snap.docs.filter((d) => {
    const order = d.data();
    return order.paymentMethod !== "cash" && (order.createdAt?.toMillis?.() ?? 0) >= sinceMs;
  }).length;
}

/** Null when this account can still enter a code, otherwise why it can't. */
async function entryBlockedReason(
  uid: string,
  type: OwnerType,
  profile: admin.firestore.DocumentSnapshot
): Promise<string | null> {
  const existing = await firestore.collection("referrals").doc(uid).get();
  if (existing.exists) return "You have already used a referral code.";

  // Auth's creation time, because the profile's own createdAt is client-writable.
  const account = await admin.auth().getUser(uid);
  const age = Date.now() - Date.parse(account.metadata.creationTime);
  if (age > ENTRY_WINDOW_DAYS * DAY_MS) {
    return "Referral codes are only for new accounts.";
  }

  const delivered =
    type === "rider"
      ? Number(profile.data()?.totalTrips ?? 0) > 0
      : !(
          await firestore
            .collection("orders")
            .where("customerId", "==", uid)
            .where("status", "==", "delivered")
            .limit(1)
            .get()
        ).empty;
  return delivered ? "Referral codes must be added before your first delivery." : null;
}

// ── Callables ───────────────────────────────────────────────────────────────

/** Everything the referral page shows. Creates the caller's code if needed. */
export const getMyReferrals = onCall({ region: "us-central1" }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "You must be logged in");
  const uid = request.auth.uid;
  const { type, profile } = await loadCaller(uid);

  const [code, rewardKobo, blocked, mine] = await Promise.all([
    ensureCode(uid, type, profile),
    getRewardKobo(type),
    entryBlockedReason(uid, type, profile),
    firestore.collection("referrals").where("referrerId", "==", uid).limit(100).get(),
  ]);

  const docs = mine.docs
    .filter((d) => d.data().referrerType === type)
    .sort((a, b) => (b.data().createdAt?.toMillis() ?? 0) - (a.data().createdAt?.toMillis() ?? 0));

  const referrals = await Promise.all(
    docs.map(async (d) => {
      const data = d.data();
      const person = (
        await firestore.collection(collectionFor(type)).doc(data.referredId).get()
      ).data();
      const surname = String(person?.surname ?? "").trim();
      const name = `${String(person?.otherName ?? "").trim()} ${
        surname ? `${surname[0]}.` : ""
      }`.trim();
      return {
        id: d.id,
        name: name || "New member",
        status: data.status as string,
        completedTrips:
          type === "rider" && data.status === "pending"
            ? Math.min(
                RIDER_REQUIRED_TRIPS,
                await countPaidDeliveries("riderId", data.referredId, data.createdAt?.toMillis())
              )
            : null,
        rewardAmountKobo: Number(data.rewardAmountKobo ?? 0),
      };
    })
  );

  return {
    code,
    rewardKobo,
    requiredTrips: type === "rider" ? RIDER_REQUIRED_TRIPS : 1,
    windowDays: type === "rider" ? RIDER_WINDOW_DAYS : null,
    canEnterCode: blocked === null,
    totalEarnedKobo: referrals.reduce((sum, r) => sum + r.rewardAmountKobo, 0),
    referrals,
  };
});

/** Records who referred the calling account. Messages are written for users. */
export const applyReferralCode = onCall({ region: "us-central1" }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "You must be logged in");
  const uid = request.auth.uid;

  const code = normalizeCode((request.data as Record<string, unknown> | null)?.code);
  if (code.length < 6 || code.length > 12) {
    throw new HttpsError("invalid-argument", "That referral code is not valid.");
  }

  const { type, profile } = await loadCaller(uid);
  const blocked = await entryBlockedReason(uid, type, profile);
  if (blocked) throw new HttpsError("failed-precondition", blocked);

  const owner = await findCodeOwner(code);
  if (!owner) throw new HttpsError("not-found", "That referral code is not valid.");
  if (owner.ownerId === uid) {
    throw new HttpsError("invalid-argument", "You can't use your own referral code.");
  }
  if (owner.ownerType !== type) {
    throw new HttpsError(
      "invalid-argument",
      type === "rider"
        ? "That code belongs to a customer. Ask for a rider's code."
        : "That code belongs to a rider. Ask for a customer's code."
    );
  }

  const referrer = await firestore.collection(collectionFor(type)).doc(owner.ownerId).get();
  if (!referrer.exists) throw new HttpsError("not-found", "That referral code is not valid.");
  const phone = profile.data()?.phone;
  if (phone && phone === referrer.data()?.phone) {
    throw new HttpsError("invalid-argument", "You can't use your own referral code.");
  }

  try {
    await firestore.collection("referrals").doc(uid).create({
      referralCode: code,
      referrerId: owner.ownerId,
      referrerType: type,
      referredId: uid,
      status: "pending",
      rewardAmountKobo: 0,
      rewardedAt: null,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  } catch (error: any) {
    if (error?.code === 6) {
      throw new HttpsError("failed-precondition", "You have already used a referral code.");
    }
    throw error;
  }
  return { ok: true };
});

// ── Rewards (daily) ─────────────────────────────────────────────────────────

/** Start of the current month in Lagos (UTC+1 all year). */
function monthStartMs(now: number): number {
  const lagos = new Date(now + 60 * 60 * 1000);
  return Date.UTC(lagos.getUTCFullYear(), lagos.getUTCMonth(), 1) - 60 * 60 * 1000;
}

async function rewardsThisMonth(referrerId: string, now: number): Promise<number> {
  const snap = await firestore
    .collection("referrals")
    .where("referrerId", "==", referrerId)
    .where("status", "==", "rewarded")
    .get();
  const start = monthStartMs(now);
  return snap.docs.filter((d) => (d.data().rewardedAt?.toMillis() ?? 0) >= start).length;
}

/** Same bank and name plus last four digits: the number itself is encrypted. */
async function bankFingerprint(riderId: string): Promise<string | null> {
  const detail = (await getPayoutDestination(riderId))?.data();
  if (!detail) return null;
  const last4 = detail.accountNumberLast4 ?? "";
  const name = String(detail.accountName ?? "").toUpperCase().replace(/\s+/g, " ").trim();
  return sha(`bank:${detail.bankCode}:${last4}:${name}`);
}

type Outcome = "rewarded" | "expired" | "rejected" | "waiting";

async function processOne(
  refDoc: admin.firestore.QueryDocumentSnapshot,
  rewards: Record<OwnerType, number>,
  now: number
): Promise<Outcome> {
  const data = refDoc.data();
  const type = data.referrerType as OwnerType;
  const { referrerId, referredId } = data;
  const rewardKobo = rewards[type];
  if (rewardKobo <= 0) return "waiting";

  const people = firestore.collection(collectionFor(type));
  const referrerRef = people.doc(referrerId);
  const [referrer, referred] = await Promise.all([referrerRef.get(), people.doc(referredId).get()]);

  const close = async (status: "expired" | "rejected", reason: string): Promise<Outcome> => {
    await refDoc.ref.update({ status, closedReason: reason });
    return status;
  };

  if (!referrer.exists || !referred.exists) return close("rejected", "account_missing");
  if (referrer.data()?.status !== (type === "rider" ? "approved" : "active")) return "waiting";

  const phone = String(referred.data()?.phone ?? "").trim();
  if (phone && phone === referrer.data()?.phone) return close("rejected", "same_phone");
  const claims = phone ? [sha(`${type}:phone:${phone}`)] : [];

  if (type === "rider") {
    if (referred.data()?.status !== "approved") return "waiting";
    // The clock starts at approval, which the rider doesn't control. Approval
    // isn't timestamped, so it is the first daily run that sees it.
    const startedAt = data.qualifyingFrom?.toMillis() as number | undefined;
    if (!startedAt) {
      await refDoc.ref.update({ qualifyingFrom: admin.firestore.Timestamp.fromMillis(now) });
    }
    const trips = await countPaidDeliveries("riderId", referredId, data.createdAt.toMillis());
    if (trips < RIDER_REQUIRED_TRIPS) {
      return startedAt && now > startedAt + RIDER_WINDOW_DAYS * DAY_MS
        ? close("expired", "window_ended")
        : "waiting";
    }
    const [theirBank, referrerBank] = await Promise.all([
      bankFingerprint(referredId),
      bankFingerprint(referrerId),
    ]);
    if (!theirBank) return "waiting"; // can't rule out a duplicate person yet
    if (theirBank === referrerBank) return close("rejected", "same_bank_account");
    claims.push(theirBank);
    if ((await rewardsThisMonth(referrerId, now)) >= MAX_RIDER_REWARDS_PER_MONTH) {
      return "waiting"; // picked up next month
    }
  } else if ((await countPaidDeliveries("customerId", referredId)) < 1) {
    return "waiting";
  }

  const claimRefs = claims.map((id) => firestore.collection("referralClaims").doc(id));
  return firestore.runTransaction(async (tx): Promise<Outcome> => {
    const fresh = await tx.get(refDoc.ref);
    if (fresh.data()?.status !== "pending") return "waiting"; // a concurrent run got it
    const taken = claimRefs.length ? await tx.getAll(...claimRefs) : [];
    const timestamp = admin.firestore.FieldValue.serverTimestamp();
    if (taken.some((c) => c.exists)) {
      tx.update(refDoc.ref, { status: "rejected", closedReason: "person_already_rewarded" });
      return "rejected";
    }
    const credit = admin.firestore.FieldValue.increment(rewardKobo);
    tx.update(
      referrerRef,
      type === "rider"
        ? { withdrawableBalanceKobo: credit, totalEarningsKobo: credit, updatedAt: timestamp }
        : { referralCredits: credit, updatedAt: timestamp }
    );
    claimRefs.forEach((ref) => tx.set(ref, { referralId: refDoc.id, createdAt: timestamp }));
    tx.update(refDoc.ref, {
      status: "rewarded",
      rewardedAt: timestamp,
      rewardAmountKobo: rewardKobo,
    });
    return "rewarded";
  });
}

async function notifyReferrer(refDoc: admin.firestore.QueryDocumentSnapshot, rewardKobo: number) {
  const { referrerId, referrerType } = refDoc.data();
  const collection = collectionFor(referrerType);
  const naira = (rewardKobo / 100).toLocaleString("en-NG");
  const title = `₦${naira} Referral Bonus! 🎉`;
  const body =
    referrerType === "rider"
      ? `A rider you referred completed ${RIDER_REQUIRED_TRIPS} deliveries. ₦${naira} is in your balance.`
      : `Your friend completed their first delivery. You have ₦${naira} in credits for your next order.`;
  await storeNotification(collection, referrerId, {
    id: `referral_reward_${refDoc.id}`,
    title,
    body,
    type: "referral_reward",
    data: { screen: "referrals" },
  });
  const tokens = await getPushTokens(collection, referrerId);
  if (tokens.length > 0) {
    await sendToExpo(tokens, title, body, { screen: "referrals", type: "referral_reward" });
  }
}

export async function processReferralRewards(now = Date.now()) {
  const [customer, rider] = await Promise.all([getRewardKobo("customer"), getRewardKobo("rider")]);
  const rewards = { customer, rider };
  const pending = await firestore.collection("referrals").where("status", "==", "pending").get();

  const counts: Record<Outcome | "failed", number> = {
    rewarded: 0,
    expired: 0,
    rejected: 0,
    waiting: 0,
    failed: 0,
  };
  // One at a time, so the monthly cap sees the rewards given just before it.
  for (const refDoc of pending.docs) {
    // Clients could once write this collection. Only records made by
    // applyReferralCode have a referrerType and are keyed by the new account.
    const { referrerType, referredId } = refDoc.data();
    if (!["customer", "rider"].includes(referrerType) || refDoc.id !== referredId) continue;
    try {
      const outcome = await processOne(refDoc, rewards, now);
      counts[outcome]++;
      if (outcome === "rewarded") {
        await notifyReferrer(refDoc, rewards[referrerType as OwnerType]).catch((error) =>
          logger.warn("Referral reward paid but not announced", {
            referralId: refDoc.id,
            error: error?.message,
          })
        );
      }
    } catch (error: any) {
      counts.failed++;
      logger.error("Referral could not be processed", {
        referralId: refDoc.id,
        error: error?.message,
      });
    }
  }
  logger.info("🎁 Referral rewards processed", counts);
  return counts;
}
