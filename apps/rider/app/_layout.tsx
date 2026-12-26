import { getSessionId } from "@/lib/session-id";
import { useAppSettingsStore } from "@/store/app-settings-store";
import { useAuthStore } from "@/store/auth-store";
import { usePricingStore } from "@/store/pricing-store";
import { getUser, listenToAppSettings, listenToPricingSettings, onAuthStateChange, signOutUser, reportError, installGlobalErrorHandlers } from "@goshats/firebase";
import { AppGate } from "@goshats/ui";
import { getRider, updateRider } from "@goshats/firebase/src/firestore/riders";
import Constants from "expo-constants";
import { useFonts } from "expo-font";
import { Slot } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { Component, type ReactNode, useEffect, useState } from "react";
import { ImageBackground, Pressable, StyleSheet, Text, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import "./global.css";

SplashScreen.preventAutoHideAsync();

// Catches uncaught exceptions and unhandled rejections — the ones that
// never reach an ErrorBoundary. Installed at module scope so it is in
// place before any screen mounts.
installGlobalErrorHandlers("rider", Constants.expoConfig?.version ?? "unknown");

class ErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    // Errors thrown during render land here and nowhere else.
    void reportError(error, {
      fatal: true,
      screen: "error-boundary",
      extra: { componentStack: (info.componentStack ?? "").slice(0, 500) },
    });
  }
  render() {
    if (this.state.hasError) {
      return (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 32 }}>
          <Text style={{ fontFamily: "PolySans-Bulky", fontSize: 18, color: "#111827", marginBottom: 12 }}>
            Something went wrong
          </Text>
          <Text style={{ fontFamily: "PolySans-Neutral", fontSize: 14, color: "#6B7280", textAlign: "center", marginBottom: 24 }}>
            An unexpected error occurred. Please restart the app.
          </Text>
          <Pressable
            onPress={() => this.setState({ hasError: false })}
            style={{ backgroundColor: "#111827", paddingHorizontal: 24, paddingVertical: 12, borderRadius: 9999 }}
          >
            <Text style={{ fontFamily: "PolySans-Bulky", fontSize: 14, color: "#FFFFFF" }}>Try Again</Text>
          </Pressable>
        </View>
      );
    }
    return this.props.children;
  }
}

function CustomSplash({
  isReady,
  onDone,
}: {
  isReady: boolean;
  onDone: () => void;
}) {
  const scale = useSharedValue(1);
  const opacity = useSharedValue(1);

  useEffect(() => {
    if (isReady) {
      scale.value = withSpring(10, { damping: 16, stiffness: 70 });
      opacity.value = withTiming(0, { duration: 550 }, (finished) => {
        if (finished) runOnJS(onDone)();
      });
    }
  }, [isReady]);

  const logoAnimStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  const containerAnimStyle = useAnimatedStyle(() => ({
    opacity: opacity.value,
  }));

  return (
    <Animated.View style={[StyleSheet.absoluteFill, containerAnimStyle]}>
      <ImageBackground
        source={require("@/assets/images/background.png")}
        style={StyleSheet.absoluteFill}
        resizeMode="cover"
      />
      <View className="flex-1 items-center justify-center">
        <Animated.Image
          source={require("@/assets/icons/splash-icon.png")}
          style={[{ width: 160, height: 160 }, logoAnimStyle]}
          resizeMode="contain"
        />
      </View>
    </Animated.View>
  );
}

export default function RootLayout() {
  const store = useAuthStore();
  const [splashDone, setSplashDone] = useState(false);

  const [fontsLoaded] = useFonts({
    "PolySans-Neutral": require("@/assets/fonts/PolySans-Neutral.otf"),
    "PolySans-Median": require("@/assets/fonts/PolySans-Median.otf"),
    "PolySans-Bulky": require("@/assets/fonts/PolySans-Bulky.otf"),
  });

  // Hide native splash immediately — custom animated splash takes over
  useEffect(() => {
    SplashScreen.hideAsync();
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChange(async (firebaseUser) => {
      // The register screen lets them in once the application is saved.
      if (useAuthStore.getState().signingUp) return;
      if (firebaseUser) {
        try {
          const profile = await getRider(firebaseUser.uid);
          if (!profile) {
            // No rider doc — check if this is a customer account
            const customerProfile = await getUser(firebaseUser.uid);
            if (customerProfile) {
              // Wrong role: customer trying to use rider app
              await signOutUser();
              store.clearAuth();
              store.setError("wrong_role");
              store.setLoading(false);
              store.setAuthInitialized(true);
              return;
            }
            // The sign-up stopped halfway. Registering again finishes it.
            await signOutUser();
            store.clearAuth();
            store.setError("signup_unfinished");
            store.setLoading(false);
            store.setAuthInitialized(true);
            return;
          }
          store.setUser(firebaseUser);
          store.setRiderProfile(profile);

          // Claim this device as the active session. Older sessions on other
          // devices will detect the mismatch via their listenToRider listener
          // (set up in (root)/_layout.tsx) and sign themselves out.
          if (profile && profile.status === "approved") {
            try {
              await updateRider(firebaseUser.uid, {
                activeDeviceId: getSessionId(),
              });
            } catch {
              // Non-fatal: if this fails (e.g. permissions), the rider can
              // still use the app, they just lose single-device guarantee
              // until next launch.
            }
          }

          // Note: suspended/pending riders are handled by (auth)/_layout.tsx
          // which redirects them to the pending-approval screen
        } catch (err) {
          if (__DEV__) console.error("Error fetching rider profile:", err);
          store.setUser(firebaseUser);
        }
      } else {
        store.clearAuth();
      }
      store.setLoading(false);
      store.setAuthInitialized(true);
    });
    return () => unsubscribe();
  }, []);

  // Listen to admin app settings — drives the maintenance kill switch and the
  // support contact details shown on the help screen.
  useEffect(() => {
    const unsub = listenToAppSettings((settings) => {
      useAppSettingsStore.getState().setSettings(settings);
    });
    return () => unsub();
  }, []);

  // Pricing settings carry riderSharePercent, which the help screen quotes as
  // the rider's cut. It must come from the same document payoutOnDelivery pays
  // from, or the app promises a split the server doesn't honour.
  useEffect(() => {
    const unsub = listenToPricingSettings((settings) => {
      usePricingStore.getState().setSettings(settings);
    });
    return () => unsub();
  }, []);

  const ready = fontsLoaded && store.authInitialized;
  const appSettings = useAppSettingsStore((s) => s.settings);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      {/* Dark-background screens set their own "light" style. */}
      <StatusBar style="dark" />
      <KeyboardProvider>
        <ErrorBoundary>
          {ready && (
            <AppGate
              maintenanceMode={appSettings?.maintenanceMode}
              maintenanceMessage={appSettings?.maintenanceMessage}
              minimumVersion={appSettings?.minimumRiderAppVersion}
              version={Constants.expoConfig?.version}
              storeLinks={{
                ios: "https://apps.apple.com/ng/app/goshats-rider/id6761738668",
                android: "https://play.google.com/store/apps/details?id=com.goshats.rider",
              }}
            >
              <Slot />
            </AppGate>
          )}
          {!splashDone && (
            <CustomSplash isReady={ready} onDone={() => setSplashDone(true)} />
          )}
        </ErrorBoundary>
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}
