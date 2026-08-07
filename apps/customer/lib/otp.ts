/**
 * Email OTP client.
 *
 * The code is generated, stored and verified entirely on the server. This file
 * used to generate the OTP with Math.random(), write it to a world-readable
 * `otps/{email}` document and compare it locally — so any client could read
 * another user's code, and a modified client could skip verification outright.
 * Nothing here ever sees the code now.
 */

export type OtpFailureReason =
  | "not_found"
  | "invalid"
  | "expired"
  | "already_used"
  | "too_many_attempts"
  | "server_error";

/** Ask the backend to issue and email a fresh code. */
export async function requestOTP(email: string): Promise<void> {
  const res = await fetch("/api/send-otp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: email.toLowerCase().trim() }),
  });

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data?.error || "send_failed");
  }
}

/** Verify a code. The comparison happens server-side. */
export async function verifyOTP(
  email: string,
  code: string
): Promise<{ valid: boolean; reason?: OtpFailureReason }> {
  try {
    const res = await fetch("/api/verify-otp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: email.toLowerCase().trim(), otp: code }),
    });

    const data = await res.json().catch(() => ({}));

    if (data?.valid === true) return { valid: true };
    return { valid: false, reason: (data?.reason as OtpFailureReason) ?? "server_error" };
  } catch {
    return { valid: false, reason: "server_error" };
  }
}
