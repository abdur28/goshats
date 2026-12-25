import * as Location from "expo-location";
import { AppState } from "react-native";

/**
 * Follows this phone's location while the app is open. Starts with the last
 * known place, which is instant, and starts by itself once the user allows
 * location or switches it on in settings. Returns a function that stops it.
 *
 * High accuracy on purpose: "Balanced" never turns on GPS, so away from Wi-Fi
 * it can wait forever for a first location.
 */
export function watchLocation(
  onLocation: (location: Location.LocationObject) => void,
  onPermission: (granted: boolean) => void,
  distanceInterval: number,
): () => void {
  let subscription: Location.LocationSubscription | null = null;
  let starting = false;
  let stopped = false;

  const start = async (ask: boolean) => {
    if (subscription || starting || stopped) return;
    starting = true;
    try {
      const { granted } = ask
        ? await Location.requestForegroundPermissionsAsync()
        : await Location.getForegroundPermissionsAsync();
      onPermission(granted);
      if (!granted || stopped) return;

      const last = await Location.getLastKnownPositionAsync({ maxAge: 10 * 60_000 });
      if (last && !stopped) onLocation(last);

      const watching = await Location.watchPositionAsync(
        { accuracy: Location.Accuracy.High, timeInterval: 3_000, distanceInterval },
        (location) => {
          if (!stopped) onLocation(location);
        },
      );
      // The screen may have closed while this was starting.
      if (stopped) watching.remove();
      else subscription = watching;
    } catch {
      // Location is switched off; the next time the app is opened tries again.
    } finally {
      starting = false;
    }
  };

  void start(true);
  const appState = AppState.addEventListener("change", (state) => {
    if (state === "active") void start(false);
  });

  return () => {
    stopped = true;
    appState.remove();
    subscription?.remove();
  };
}
