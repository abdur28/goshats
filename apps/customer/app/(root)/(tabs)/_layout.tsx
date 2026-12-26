import { COLORS } from "@/constants/theme";
import { TAB_BAR_HEIGHT, tabBarBottom } from "@goshats/ui";
import { Tabs } from "expo-router";
import { Home, Profile, Receipt21, Routing2 } from "iconsax-react-native";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

const TAB_CONFIG = [
  { name: "index", label: "Home", Icon: Home },
  { name: "orders", label: "Orders", Icon: Receipt21 },
  { name: "activity", label: "Activity", Icon: Routing2 },
  { name: "profile", label: "Profile", Icon: Profile },
] as const;

const CIRCLE = 70;
const GAP = 0;
const BG_CIRCLE = TAB_BAR_HEIGHT;
const TRACK_HEIGHT = CIRCLE * 0.65;
const TRACK_HPAD = CIRCLE * 0.15;

export default function TabsLayout() {
  const insets = useSafeAreaInsets();

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        // Using bottom tabs ensures screens are kept mounted in memory,
        // completely preventing the map flashing when switching tabs.
      }}
      tabBar={({ state, navigation }) => {
        return (
          <View
            pointerEvents="box-none"
            style={{
              position: "absolute",
              bottom: tabBarBottom(insets.bottom),
              left: 0,
              right: 0,
              alignItems: "center",
            }}
          >
            <View style={{ position: "relative" }}>
              {/* Pill track behind everything */}
              <View
                style={{
                  position: "absolute",
                  top: (BG_CIRCLE - TRACK_HEIGHT) / 2,
                  left: -TRACK_HPAD,
                  right: -TRACK_HPAD,
                  height: TRACK_HEIGHT,
                  borderRadius: TRACK_HEIGHT / 2,
                  backgroundColor: "#E0E0E0",
                  zIndex: 0,
                }}
              />
              {/* Circles row */}
              <View style={{ flexDirection: "row", gap: GAP, zIndex: 1 }}>
                {state.routes.map((route, index) => {
                  const isFocused = state.index === index;
                  const configItem = TAB_CONFIG.find(
                    (t) => t.name === route.name,
                  );

                  // If we don't have a config for this route, skip it
                  if (!configItem) return null;
                  const TabIcon = configItem.Icon;

                  const onPress = () => {
                    const event = navigation.emit({
                      type: "tabPress",
                      target: route.key,
                      canPreventDefault: true,
                    });

                    if (!isFocused && !event.defaultPrevented) {
                      navigation.navigate(route.name);
                    }
                  };

                  return (
                    <Pressable
                      key={route.key}
                      onPress={onPress}
                      accessibilityRole="tab"
                      accessibilityLabel={configItem.label}
                      accessibilityState={{ selected: isFocused }}
                      style={{
                        width: BG_CIRCLE,
                        height: BG_CIRCLE,
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      {/* Background circle */}
                      <View
                        style={{
                          position: "absolute",
                          width: BG_CIRCLE,
                          height: BG_CIRCLE,
                          borderRadius: BG_CIRCLE / 2,
                          backgroundColor: "#E0E0E0",
                        }}
                      />
                      {/* Foreground circle */}
                      <View
                        style={{
                          width: CIRCLE,
                          height: CIRCLE,
                          borderRadius: CIRCLE / 2,
                          backgroundColor: isFocused
                            ? COLORS.primary
                            : "#F5F5F5",
                          borderWidth: 2,
                          borderColor: isFocused ? COLORS.primary : "#DCDCDC",
                          alignItems: "center",
                          justifyContent: "center",
                          zIndex: 1,
                        }}
                      >
                        <TabIcon
                          size={26}
                          color={isFocused ? "#FFFFFF" : "#777777"}
                          variant={isFocused ? "Bold" : "Linear"}
                        />
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          </View>
        );
      }}
    >
      {TAB_CONFIG.map((tab) => (
        <Tabs.Screen key={tab.name} name={tab.name} />
      ))}
    </Tabs>
  );
}
