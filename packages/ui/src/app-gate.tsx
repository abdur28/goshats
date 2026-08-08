import { Text, View } from "react-native";

interface AppGateProps {
  /** Undefined while settings/app is still loading — never blocks in that state. */
  maintenanceMode?: boolean;
  maintenanceMessage?: string;
  children: React.ReactNode;
}

/**
 * Blocks the app when operations turns maintenance on in settings/app. This is
 * the only remote lever that needs no store release, so it has to work: the
 * flag was editable in admin long before anything read it.
 *
 * Fails open. If settings can't be read, `maintenanceMode` is undefined and the
 * app stays usable — a failed config read must never lock every customer out.
 */
export function AppGate({
  maintenanceMode,
  maintenanceMessage,
  children,
}: AppGateProps) {
  if (!maintenanceMode) return <>{children}</>;

  return (
    <View className="flex-1 bg-white items-center justify-center px-8">
      <Text className="font-sans-bold text-2xl text-gray-900 text-center mb-3">
        Down for maintenance
      </Text>
      <Text className="font-sans text-base text-gray-500 text-center leading-6">
        {maintenanceMessage?.trim() ||
          "GoShats is temporarily unavailable while we carry out maintenance. Please check back shortly."}
      </Text>
    </View>
  );
}
