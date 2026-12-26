/**
 * Proxies OTP verification to the admin backend. The comparison happens there,
 * against a salted digest with an attempt cap — the client never sees the code
 * and cannot skip the check.
 */
export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { email, otp } = body;

    if (!email || !otp) {
      return Response.json(
        { valid: false, reason: "invalid" },
        { status: 400 }
      );
    }

    const backendUrl = process.env.EXPO_PUBLIC_ADMIN_API_URL;
    const apiKey = process.env.EMAIL_API_KEY;

    if (!backendUrl || !apiKey) {
      console.error("Missing environment variables");
      return Response.json(
        { valid: false, reason: "server_error" },
        { status: 500 }
      );
    }

    const response = await fetch(`${backendUrl}/api/verify-otp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        // Limits apply to each person, not to this server as a whole.
        "x-client-ip": (request.headers.get("x-forwarded-for") ?? "").split(",")[0].trim(),
      },
      body: JSON.stringify({ email, otp }),
    });

    const data = await response.json();
    return Response.json(data, { status: response.status });
  } catch (error) {
    console.error("Error in verify-otp API route:", error);
    return Response.json(
      { valid: false, reason: "server_error" },
      { status: 500 }
    );
  }
}
