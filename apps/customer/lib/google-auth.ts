import {
  GoogleSignin,
  isSuccessResponse,
} from "@react-native-google-signin/google-signin";

const WEB_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID;

/**
 * Google sign-in failure carrying the underlying Google Play services status
 * code, so the caller can report it. On Android `code` is the numeric
 * GoogleSignInStatusCodes value as a string — the ones that matter:
 *
 *   "10"    DEVELOPER_ERROR — the running APK's signing certificate + package
 *           name pair is not registered as an Android OAuth client. On a Play
 *           track this is the *Play App Signing* SHA-1, not the upload key.
 *   "12500" SIGN_IN_FAILED  — generic; usually the same misconfiguration.
 *   "7"     NETWORK_ERROR
 *   "12502" SIGN_IN_CURRENTLY_IN_PROGRESS
 */
export class GoogleSignInError extends Error {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = "GoogleSignInError";
    this.code = code;
  }
}

export function configureGoogleSignIn(): void {
  GoogleSignin.configure({
    webClientId: WEB_CLIENT_ID,
  });
}

/**
 * Runs the native Google sign-in flow.
 *
 * Returns `null` only when the user genuinely dismissed the picker. Every
 * other outcome — including "signed in but Google handed back no ID token",
 * which is what a misconfigured Android OAuth client looks like — throws a
 * {@link GoogleSignInError} so it is reported rather than silently ignored.
 */
export async function getGoogleIdToken(): Promise<string | null> {
  if (!WEB_CLIENT_ID) {
    throw new GoogleSignInError(
      "EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID is not set in this build",
      "MISSING_WEB_CLIENT_ID",
    );
  }

  try {
    await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
  } catch (error: any) {
    throw new GoogleSignInError(
      error?.message ?? "Google Play services unavailable",
      String(error?.code ?? "PLAY_SERVICES_NOT_AVAILABLE"),
    );
  }

  let response;
  try {
    response = await GoogleSignin.signIn();
  } catch (error: any) {
    throw new GoogleSignInError(
      error?.message ?? "Google sign-in failed",
      String(error?.code ?? "UNKNOWN"),
    );
  }

  // v13 reports dismissal as a result, not a throw.
  if (!isSuccessResponse(response)) {
    return null;
  }

  const idToken = response.data?.idToken;
  if (!idToken) {
    // The picker completed but Google returned no ID token. This is the
    // "account picker, then a blank screen" symptom: the sign-in itself
    // succeeded locally, and only the token request was rejected.
    throw new GoogleSignInError(
      "Google returned no ID token for the signed-in account",
      "NO_ID_TOKEN",
    );
  }

  return idToken;
}

export async function signOutGoogle(): Promise<void> {
  try {
    await GoogleSignin.signOut();
  } catch {
    // Ignore errors when signing out of Google
  }
}
