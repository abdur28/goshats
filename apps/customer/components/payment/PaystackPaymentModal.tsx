import { COLORS } from "@/constants/theme";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { callableMessage, startCardSave, type CardSave } from "@goshats/firebase";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Modal, Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";

interface PaystackPaymentModalProps {
  visible: boolean;
  onClose: () => void;
  onSuccess: (reference: string) => void;
}

type Step = "opening" | "paying" | "checking" | "error";

const CHECK_EVERY_MS = 3000;
const MAX_CHECKS = 20;

/**
 * Saves a card on Paystack's own page, so the card number never touches the app
 * or our servers. The ₦50 it costs comes back as credit.
 */
export default function PaystackPaymentModal({
  visible,
  onClose,
  onSuccess,
}: PaystackPaymentModalProps) {
  const insets = useSafeAreaInsets();
  const [step, setStep] = useState<Step>("opening");
  const [save, setSave] = useState<CardSave | null>(null);
  const [error, setError] = useState("");
  // Changes on every start and close, so a late answer is ignored.
  const attempt = useRef(0);

  const fail = (message: string) => {
    setError(message);
    setStep("error");
  };

  const start = useCallback(async () => {
    const mine = ++attempt.current;
    setSave(null);
    setStep("opening");
    try {
      const started = await startCardSave();
      if (mine !== attempt.current) return;
      setSave(started);
      setStep("paying");
    } catch (err) {
      if (mine === attempt.current) {
        fail(callableMessage(err, "Couldn't open the payment page. Please try again."));
      }
    }
  }, []);

  useEffect(() => {
    if (visible) void start();
    return () => {
      attempt.current++;
    };
  }, [visible, start]);

  const check = async (reference: string) => {
    const mine = ++attempt.current;
    setStep("checking");
    for (let i = 0; i < MAX_CHECKS; i++) {
      const status = await fetch(`/api/paystack-verify?reference=${reference}`)
        .then((res) => res.json())
        .then((body) => body?.data?.status)
        .catch(() => null);
      if (mine !== attempt.current) return;
      if (status === "success") return onSuccess(reference);
      if (status === "failed" || status === "reversed") {
        return fail("Your bank declined the card. Nothing was charged.");
      }
      await new Promise((resolve) => setTimeout(resolve, CHECK_EVERY_MS));
      if (mine !== attempt.current) return;
    }
    fail("We couldn't confirm it yet. If you were charged, your card will show up here shortly.");
  };

  /** Returns false when the page is one of our own signals, not a real page. */
  const mayOpen = (url: string): boolean => {
    if (!save || step !== "paying") return true;
    if (url.startsWith(save.doneUrl)) {
      void check(save.reference);
      return false;
    }
    if (url.startsWith(save.cancelUrl)) {
      onClose();
      return false;
    }
    return true;
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <View
        style={{
          flex: 1,
          backgroundColor: "#FFFFFF",
          paddingTop: insets.top > 0 ? insets.top : 16,
          paddingBottom: insets.bottom,
        }}
      >
        <View className="flex-row items-center px-5 py-3 border-b border-gray-100">
          <Pressable
            onPress={onClose}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel="Close"
          >
            <MaterialCommunityIcons name="close" size={24} color="#111827" />
          </Pressable>
          <Text className="flex-1 text-center font-sans-bold text-[17px] text-gray-900">
            Add a card
          </Text>
          <View style={{ width: 24 }} />
        </View>
        <Text className="font-sans text-xs text-gray-500 text-center px-6 py-3">
          Paystack charges ₦50 to check the card. We give it back as credit.
        </Text>

        {step === "paying" && save ? (
          <WebView
            source={{ uri: save.url }}
            style={{ flex: 1 }}
            onShouldStartLoadWithRequest={({ url }) => mayOpen(url)}
            // Android doesn't ask before following a redirect.
            onNavigationStateChange={({ url }) => void mayOpen(url)}
            onError={() => fail("Couldn't load the payment page. Check your internet.")}
            startInLoadingState
            javaScriptEnabled
            domStorageEnabled
          />
        ) : (
          <View className="flex-1 items-center justify-center px-8">
            {step === "error" ? (
              <>
                <Text className="font-sans text-base text-gray-700 text-center leading-6">
                  {error}
                </Text>
                <Pressable
                  onPress={start}
                  accessibilityRole="button"
                  className="mt-6 bg-primary rounded-full px-10 py-4 active:opacity-80"
                >
                  <Text className="font-sans-bold text-base text-white">Try again</Text>
                </Pressable>
              </>
            ) : (
              <>
                <ActivityIndicator color={COLORS.primary} size="large" />
                <Text className="font-sans text-sm text-gray-500 mt-4 text-center">
                  {step === "checking"
                    ? "Confirming with your bank..."
                    : "Opening Paystack..."}
                </Text>
              </>
            )}
          </View>
        )}
      </View>
    </Modal>
  );
}
