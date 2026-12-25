import { Linking } from "react-native";
import type { CallPersonInput } from "./types";

// In-app calls need the phone's own call screen, so the web build only dials.
export function CallHost() {
  return null;
}

export function callPerson({ phone }: CallPersonInput): void {
  if (phone) Linking.openURL(`tel:${phone}`);
}
