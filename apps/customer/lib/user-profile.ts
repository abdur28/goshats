import { createUser, getRider, getUser, signOutUser } from "@goshats/firebase";
import { countryFromPhone, type User } from "@goshats/types";
import type { User as FirebaseUser } from "firebase/auth";

// The server gives every account its real, unique code; this is a placeholder.
function generateReferralCode(name: string): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const prefix = name
    .replace(/[^a-zA-Z]/g, "")
    .substring(0, 4)
    .toUpperCase()
    .padEnd(4, "X");
  const suffix = Array.from(
    { length: 4 },
    () => chars[Math.floor(Math.random() * chars.length)],
  ).join("");
  return prefix + suffix;
}

/**
 * The account's profile, created when it doesn't have one yet: a new account,
 * or one whose sign-up stopped halfway.
 * - Rider account → signs out and throws "wrong_role"
 * - Suspended → signs out and throws "account_suspended"
 */
export async function loadOrCreateProfile(
  account: FirebaseUser,
  details: Partial<Pick<User, "surname" | "otherName" | "phone">> = {},
): Promise<User> {
  let profile = await getUser(account.uid);

  if (!profile) {
    if (await getRider(account.uid)) {
      await signOutUser();
      throw new Error("wrong_role");
    }
    const names = (account.displayName ?? "").trim().split(/\s+/);
    const surname = details.surname || names.pop() || "";
    const phone = details.phone ?? "";
    await createUser(account.uid, {
      surname,
      otherName: details.otherName || names.join(" "),
      email: account.email ?? "",
      phone,
      countryCode: countryFromPhone(phone),
      profilePhotoUrl: account.photoURL ?? null,
      referralCode: generateReferralCode(surname || "USER"),
      referralCredits: 0,
      isPhoneVerified: false,
      isEmailVerified: !!account.email,
      status: "active",
      fcmTokens: [],
      notifyPush: true,
      notifyEmail: true,
      notifySms: true,
      notifyNewsletter: true,
    });
    profile = await getUser(account.uid);
    if (!profile) throw new Error("profile_missing");
  }

  if (profile.status !== "active") {
    await signOutUser();
    throw new Error("account_suspended");
  }
  return profile;
}
