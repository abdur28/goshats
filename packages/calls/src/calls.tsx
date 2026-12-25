import { Alert, Linking } from "react-native";
import { placeCall } from "./manager";
import type { CallPersonInput } from "./types";

export { CallHost } from "./call-host";

const dial = (phone: string) => Linking.openURL(`tel:${phone}`);

/** Offers a free in-app call or a normal phone call. */
export function callPerson({ orderId, name, phone }: CallPersonInput): void {
  const offerPhone = (title: string, message: string) =>
    Alert.alert(title, message, [
      ...(phone ? [{ text: "Phone call", onPress: () => void dial(phone) }] : []),
      { text: "Close", style: "cancel" as const },
    ]);

  const callInApp = async () => {
    const problem = await placeCall({
      orderId,
      name,
      onUnanswered: () => offerPhone("No answer", `${name} didn't answer.`),
    });
    if (problem) offerPhone("Couldn't call", problem);
  };

  Alert.alert(
    `Call ${name}`,
    "In-app calls are free and use your data.",
    [
      { text: "Cancel", style: "cancel" },
      ...(phone ? [{ text: "Phone call", onPress: () => void dial(phone) }] : []),
      { text: "In-app call", onPress: () => void callInApp() },
    ],
    { cancelable: true }
  );
}
