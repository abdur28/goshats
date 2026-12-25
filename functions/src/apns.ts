import { createPrivateKey, sign } from "crypto";
import http2 from "http2";

/**
 * Makes an iPhone ring. Firebase cannot send this kind of push, so it goes
 * straight to Apple, signed with the APNS_KEY secret (the .p8 file's text).
 */

// Neither is secret; both are printed next to the key in the Apple account.
const KEY_ID = "WK4DHJ3JND";
const TEAM_ID = "63849CL7RV";

const PRODUCTION = "https://api.push.apple.com";
/** Only for apps installed from Xcode or a development build. */
const SANDBOX = "https://api.sandbox.push.apple.com";
const TIMEOUT_MS = 8000;
/** Apple refuses tokens older than an hour, and ones renewed too often. */
const JWT_REUSE_MS = 45 * 60 * 1000;

let cachedJwt: { value: string; issuedAt: number } | null = null;

class ApnsError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}

function providerToken(): string {
  if (cachedJwt && Date.now() - cachedJwt.issuedAt < JWT_REUSE_MS) return cachedJwt.value;
  const pem = process.env.APNS_KEY?.trim();
  if (!pem) throw new ApnsError("apns/not-configured", "APNS_KEY is not set");

  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const issuedAt = Date.now();
  const body = `${encode({ alg: "ES256", kid: KEY_ID })}.${encode({
    iss: TEAM_ID,
    iat: Math.floor(issuedAt / 1000),
  })}`;
  const signature = sign("sha256", Buffer.from(body), {
    key: createPrivateKey(pem),
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  cachedJwt = { value: `${body}.${signature}`, issuedAt };
  return cachedJwt.value;
}

function post(host: string, token: string, headers: object, body: string) {
  return new Promise<{ status: number; reason: string }>((resolve, reject) => {
    const session = http2.connect(host);
    const fail = (error: Error) => {
      clearTimeout(timer);
      session.destroy();
      reject(error);
    };
    const timer = setTimeout(
      () => fail(new ApnsError("apns/timeout", "Apple did not answer in time")),
      TIMEOUT_MS
    );
    session.on("error", fail);

    const request = session.request({
      ":method": "POST",
      ":path": `/3/device/${token}`,
      ...headers,
    });
    let status = 0;
    let text = "";
    request.setEncoding("utf8");
    request.on("response", (response) => (status = Number(response[":status"])));
    request.on("data", (chunk) => (text += chunk));
    request.on("error", fail);
    request.on("end", () => {
      clearTimeout(timer);
      session.close();
      let reason = "";
      try {
        reason = JSON.parse(text).reason ?? "";
      } catch {
        // Apple sends no body on success.
      }
      resolve({ status, reason });
    });
    request.end(body);
  });
}

export async function sendVoipPush(input: {
  token: string;
  bundleId: string;
  ttlMs: number;
  payload: object;
}): Promise<void> {
  const headers = {
    authorization: `bearer ${providerToken()}`,
    "apns-push-type": "voip",
    "apns-topic": `${input.bundleId}.voip`,
    "apns-priority": "10",
    "apns-expiration": String(Math.floor((Date.now() + input.ttlMs) / 1000)),
  };
  const body = JSON.stringify(input.payload);

  let result = await post(PRODUCTION, input.token, headers, body);
  // The phone does not say which kind of build it runs. Apple does, by not
  // recognising the token.
  if (result.reason === "BadDeviceToken") {
    result = await post(SANDBOX, input.token, headers, body);
  }
  if (result.status === 200) return;
  throw new ApnsError(
    result.reason === "Unregistered" || result.reason === "BadDeviceToken"
      ? "apns/unregistered"
      : `apns/${result.reason || result.status}`,
    "Apple refused the push"
  );
}
