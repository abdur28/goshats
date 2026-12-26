import {
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  sendPasswordResetEmail,
  updatePassword,
  reauthenticateWithCredential,
  EmailAuthProvider,
  onAuthStateChanged,
  signInWithCredential,
  GoogleAuthProvider,
  OAuthProvider,
  type User as FirebaseUser,
  type Unsubscribe,
} from "firebase/auth";
import { auth } from "./config";

export async function signInWithEmail(
  email: string,
  password: string
): Promise<FirebaseUser> {
  const result = await signInWithEmailAndPassword(auth, email, password);
  return result.user;
}

export async function registerWithEmail(
  email: string,
  password: string
): Promise<FirebaseUser> {
  const result = await createUserWithEmailAndPassword(auth, email, password);
  return result.user;
}

export async function signInWithGoogle(
  idToken: string
): Promise<FirebaseUser> {
  const credential = GoogleAuthProvider.credential(idToken);
  const result = await signInWithCredential(auth, credential);
  return result.user;
}

export async function signInWithApple(
  identityToken: string,
  nonce: string
): Promise<FirebaseUser> {
  const provider = new OAuthProvider("apple.com");
  const credential = provider.credential({
    idToken: identityToken,
    rawNonce: nonce,
  });
  const result = await signInWithCredential(auth, credential);
  return result.user;
}

let beforeSignOut: (() => Promise<void>) | null = null;

/** Runs while the user is still signed in, e.g. to stop calls ringing here. */
export function setBeforeSignOut(task: (() => Promise<void>) | null): void {
  beforeSignOut = task;
}

export async function signOutUser(): Promise<void> {
  if (beforeSignOut) {
    // Signing out must still work offline, so never wait long for this.
    await Promise.race([
      beforeSignOut().catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 3000)),
    ]);
  }
  await signOut(auth);
}

/**
 * Emails a link for choosing a new password. Our own email and page; Firebase's
 * plain one is the fallback, so a problem on our server locks nobody out.
 */
export async function sendPasswordReset(email: string): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let status = 0;
  try {
    const res = await fetch(
      `${process.env.EXPO_PUBLIC_ADMIN_API_URL}/api/request-password-reset`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim() }),
        signal: controller.signal,
      }
    );
    status = res.status;
    if (res.ok && (await res.json())?.success === true) return;
  } catch {
    // Not reachable: use the fallback below.
  } finally {
    clearTimeout(timer);
  }
  if (status === 429) {
    throw Object.assign(new Error("Too many reset requests"), {
      code: "auth/too-many-requests",
    });
  }
  await sendPasswordResetEmail(auth, email.trim());
}

export async function updateUserPassword(
  currentPassword: string,
  newPassword: string
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.email) throw new Error("No authenticated user");

  const credential = EmailAuthProvider.credential(user.email, currentPassword);
  await reauthenticateWithCredential(user, credential);
  await updatePassword(user, newPassword);
}

export function onAuthStateChange(
  callback: (user: FirebaseUser | null) => void
): Unsubscribe {
  return onAuthStateChanged(auth, callback);
}

export function getCurrentUser(): FirebaseUser | null {
  return auth.currentUser;
}
