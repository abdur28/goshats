import { initializeApp, getApp, getApps } from "firebase/app";
import { initializeAuth, getAuth } from "firebase/auth";
// @ts-expect-error - getReactNativePersistence is exported at runtime via RN entry point
import { getReactNativePersistence } from "firebase/auth";
import { getDatabase } from "firebase/database";
import { initializeFirestore, getFirestore, memoryLocalCache } from "firebase/firestore";
import { getStorage } from "firebase/storage";
import { getFunctions } from "firebase/functions";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";

const firebaseConfig = {
  apiKey: process.env.EXPO_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN,
  databaseURL: process.env.EXPO_PUBLIC_FIREBASE_DATABASE_URL,
  projectId: process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: process.env.EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.EXPO_PUBLIC_FIREBASE_APP_ID,
  measurementId: process.env.EXPO_PUBLIC_FIREBASE_MEASUREMENT_ID,
};

// This module runs again on every Fast Refresh, and each `initialize*` call
// throws if it has already run ("app/duplicate-app",
// "firestore/already-initialized", "auth/already-initialized"). Reuse the
// existing instance instead so hot reload doesn't crash the app.
export const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

export const db = (() => {
  try {
    return initializeFirestore(app, {
      localCache: memoryLocalCache(),
      experimentalForceLongPolling: true,
    });
  } catch {
    // Already initialised (hot reload) — the original settings still apply.
    return getFirestore(app);
  }
})();

export const rtdb = getDatabase(app);

export const storage = getStorage(app);

export const auth = (() => {
  try {
    return Platform.OS !== "web"
      ? initializeAuth(app, {
          persistence: getReactNativePersistence(AsyncStorage),
        })
      : initializeAuth(app);
  } catch {
    return getAuth(app);
  }
})();

export const functions = getFunctions(app);
