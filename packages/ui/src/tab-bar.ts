import { Platform } from "react-native";

/** The floating tab bar's circles; the bar is exactly this tall. */
export const TAB_BAR_HEIGHT = 75;

/** Gap between the bottom of the screen and the tab bar. */
export function tabBarBottom(bottomInset: number): number {
  return Math.max(bottomInset, Platform.OS === "android" ? 60 : 12);
}
