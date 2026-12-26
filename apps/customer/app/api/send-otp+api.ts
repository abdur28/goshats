/**
 * Proxies an OTP request to the admin backend, which generates, stores and
 * emails the code. The app no longer creates or sees the OTP — it used to
 * generate one, write it to Firestore and pass it through here, which meant the
 * caller already knew the secret it was about to be tested on.
 */
export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { email } = body;

    if (!email) {
      return Response.json(
        { success: false, error: "Email is required" },
        { status: 400 }
      );
    }

    const backendUrl = process.env.EXPO_PUBLIC_ADMIN_API_URL;
    const apiKey = process.env.EMAIL_API_KEY;

    if (!backendUrl || !apiKey) {
      console.error("Missing environment variables");
      return Response.json(
        { success: false, error: "Server configuration error" },
        { status: 500 }
      );
    }

    const response = await fetch(`${backendUrl}/api/send-otp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        // Limits apply to each person, not to this server as a whole.
        "x-client-ip": (request.headers.get("x-forwarded-for") ?? "").split(",")[0].trim(),
      },
      body: JSON.stringify({ email }),
    });

    const data = await response.json();
    return Response.json(data, { status: response.status });
  } catch (error) {
    console.error("Error in send-otp API route:", error);
    return Response.json(
      { success: false, error: "Failed to send OTP. Please try again." },
      { status: 500 }
    );
  }
}
