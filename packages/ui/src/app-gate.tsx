import { Linking, Platform, Pressable, Text, View } from "react-native";

interface AppGateProps {
  /** Undefined while settings/app is still loading — never blocks in that state. */
  maintenanceMode?: boolean;
  maintenanceMessage?: string;
  /** The oldest version still allowed, from the admin's settings. */
  minimumVersion?: string;
  version?: string;
  storeLinks: { ios: string; android: string };
  children: React.ReactNode;
}

/** False for anything unreadable: a typo in admin must not lock everyone out. */
export function isOlderThan(version?: string, minimum?: string): boolean {
  const parts = [version, minimum].map((v) =>
    /^\d+(\.\d+){0,2}$/.test(v?.trim() ?? "") ? v!.trim().split(".").map(Number) : null,
  );
  const [mine, needed] = parts;
  if (!mine || !needed) return false;
  for (let i = 0; i < 3; i++) {
    const difference = (mine[i] ?? 0) - (needed[i] ?? 0);
    if (difference !== 0) return difference < 0;
  }
  return false;
}

/**
 * Blocks the app when operations turns maintenance on in settings/app, or when
 * this version is older than the minimum set there.
 *
 * Fails open. If settings can't be read the app stays usable — a failed config
 * read must never lock every customer out.
 */
export function AppGate({
  maintenanceMode,
  maintenanceMessage,
  minimumVersion,
  version,
  storeLinks,
  children,
}: AppGateProps) {
  const outdated = isOlderThan(version, minimumVersion);
  if (!maintenanceMode && !outdated) return <>{children}</>;

  return (
    <View className="flex-1 bg-white items-center justify-center px-8">
      <Text className="font-sans-bold text-2xl text-gray-900 text-center mb-3">
        {maintenanceMode ? "Down for maintenance" : "Please update GoShats"}
      </Text>
      <Text className="font-sans text-base text-gray-500 text-center leading-6">
        {maintenanceMode
          ? maintenanceMessage?.trim() ||
            "GoShats is temporarily unavailable while we carry out maintenance. Please check back shortly."
          : "This version no longer works. Update to keep going, it only takes a minute."}
      </Text>
      {!maintenanceMode && (
        <Pressable
          onPress={() =>
            Linking.openURL(Platform.OS === "ios" ? storeLinks.ios : storeLinks.android)
          }
          accessibilityRole="button"
          className="mt-8 bg-primary rounded-full px-10 py-4 active:opacity-80"
        >
          <Text className="font-sans-bold text-base text-white">Update now</Text>
        </Pressable>
      )}
    </View>
  );
}
