import * as Location from "expo-location";
import { Alert, Linking, Platform } from "react-native";

function sendToSettings(title: string, message: string): void {
  Alert.alert(title, message, [
    { text: "Not now", style: "cancel" },
    { text: "Open settings", onPress: () => void Linking.openSettings() },
  ]);
}

/**
 * Everything that must be true before a rider can go online. Explains what is
 * wrong when something isn't: a rider without a location is invisible to
 * customers and would wait all day for a request that cannot come.
 */
export async function ensureLocationReady(): Promise<boolean> {
  const permission = await Location.requestForegroundPermissionsAsync();
  if (!permission.granted) {
    sendToSettings(
      "Location is off",
      "Customers can only find you when GoShats Rider can see your location. Allow it in settings to go online.",
    );
    return false;
  }

  if (permission.android?.accuracy === "coarse" || permission.ios?.accuracy === "reduced") {
    sendToSettings(
      "Turn on precise location",
      "GoShats Rider only gets your rough area right now. Turn on precise location in settings so customers see where you really are.",
    );
    return false;
  }

  if (!(await Location.hasServicesEnabledAsync())) {
    if (Platform.OS === "android") {
      try {
        await Location.enableNetworkProviderAsync(); // Android's own "turn on location" box
        return true;
      } catch {
        // They said no; explain below.
      }
    }
    Alert.alert("Turn on location", "Your phone's location is switched off. Turn it on to go online.");
    return false;
  }

  return true;
}
