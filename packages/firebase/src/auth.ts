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

/**
 * Creates the account, or signs in to it when an earlier sign-up stopped
 * halfway. The caller decides from the profile whether it is really new.
 */
export async function registerOrResume(
  email: string,
  password: string
): Promise<{ user: FirebaseUser; isNew: boolean }> {
  try {
    return { user: await registerWithEmail(email, password), isNew: true };
  } catch (error: any) {
    if (error?.code !== "auth/email-already-in-use") throw error;
    try {
      return { user: await signInWithEmail(email, password), isNew: false };
    } catch {
      throw error;
    }
  }
}

/** False for people who only ever used Google or Apple. */
export function hasPassword(user: FirebaseUser | null): boolean {
  return !!user?.providerData.some((p) => p.providerId === "password");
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

const beforeSignOut = new Set<() => Promise<void>>();

/**
 * Runs while the user is still signed in, e.g. to stop calls ringing here.
 * Returns a function that takes the task away again.
 */
export function addBeforeSignOut(task: () => Promise<void>): () => void {
  beforeSignOut.add(task);
  return () => {
    beforeSignOut.delete(task);
  };
}

/** Skips the tasks above, for an account that no longer exists. */
export async function signOutDeletedAccount(): Promise<void> {
  await signOut(auth);
}

export async function signOutUser(): Promise<void> {
  if (beforeSignOut.size > 0) {
    // Signing out must still work offline, so never wait long for this.
    await Promise.race([
      Promise.allSettled([...beforeSignOut].map((task) => task())),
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
