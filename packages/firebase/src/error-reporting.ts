import { addDoc, collection, serverTimestamp } from "firebase/firestore";
import { Platform } from "react-native";
import { db } from "./config";
import { auth } from "./config";

/**
 * Lightweight crash reporting for JavaScript errors.
 *
 * Deliberately JS-only, with no native module: it can therefore ship over EAS
 * Update without a store build. That covers the large majority of real
 * failures in a React Native app — undefined property reads, bad state, failed
 * requests — but not native crashes, which need Sentry or Crashlytics and a
 * new binary.
 *
 * Everything here fails silently. A reporter that throws while reporting an
 * error turns one broken screen into a broken app.
 */

/** Keep documents small and bounded — this collection is client-writable. */
const MAX_MESSAGE = 500;
const MAX_STACK = 4000;

let appName = "unknown";
let appVersion = "unknown";
/** Errors seen this session, so a render loop can't write thousands of docs. */
const seen = new Set<string>();
let writtenThisSession = 0;
const MAX_PER_SESSION = 20;

export interface ErrorContext {
  /** Where it happened — screen name, or the operation that failed. */
  screen?: string;
  /** True when the error took the UI down rather than being handled. */
  fatal?: boolean;
  /** Anything else worth knowing, kept short. */
  extra?: Record<string, string | number | boolean | null>;
}

export function configureErrorReporting(name: string, version: string) {
  appName = name;
  appVersion = version;
}

export async function reportError(
  error: unknown,
  context: ErrorContext = {}
): Promise<void> {
  try {
    if (writtenThisSession >= MAX_PER_SESSION) return;

    const err = error instanceof Error ? error : new Error(String(error));
    const message = String(err.message ?? "").slice(0, MAX_MESSAGE);
    const stack = String(err.stack ?? "").slice(0, MAX_STACK);

    // The same error repeating (a render loop, a poll that keeps failing) is
    // one problem, not hundreds.
    const key = `${message}::${context.screen ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    writtenThisSession++;

    await addDoc(collection(db, "app_errors"), {
      message,
      stack,
      app: appName,
      appVersion,
      platform: Platform.OS,
      osVersion: String(Platform.Version ?? ""),
      screen: context.screen ?? null,
      fatal: context.fatal ?? false,
      // Who hit it, when there is a session — makes a report actionable.
      userId: auth.currentUser?.uid ?? null,
      extra: context.extra ?? null,
      createdAt: serverTimestamp(),
    });
  } catch {
    // Never let reporting failure surface to the user.
  }
}

/**
 * Catches errors that escape React entirely: unhandled promise rejections and
 * uncaught exceptions. An ErrorBoundary only sees errors thrown during render.
 */
export function installGlobalErrorHandlers(name: string, version: string) {
  configureErrorReporting(name, version);

  // React Native's global handler. Chain to the previous one so the redbox and
  // normal fatal handling still happen.
  const globalAny = globalThis as unknown as {
    ErrorUtils?: {
      getGlobalHandler: () => (e: unknown, isFatal?: boolean) => void;
      setGlobalHandler: (h: (e: unknown, isFatal?: boolean) => void) => void;
    };
  };

  const errorUtils = globalAny.ErrorUtils;
  if (errorUtils) {
    const previous = errorUtils.getGlobalHandler();
    errorUtils.setGlobalHandler((e, isFatal) => {
      void reportError(e, { fatal: !!isFatal, screen: "global" });
      previous?.(e, isFatal);
    });
  }

  // Unhandled promise rejections — the common case for a failed await that
  // nobody caught.
  const rejectionTracking = globalThis as unknown as {
    HermesInternal?: unknown;
  };
  if (rejectionTracking) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const tracking = require("promise/setimmediate/rejection-tracking");
      tracking.enable({
        allRejections: true,
        onUnhandled: (_id: number, rejection: unknown) => {
          void reportError(rejection, { screen: "unhandled-rejection" });
        },
        onHandled: () => {},
      });
    } catch {
      // Not available in this environment — the global handler still applies.
    }
  }
}
