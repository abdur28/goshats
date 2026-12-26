import { useAppSettingsStore } from "@/store/app-settings-store";
import { Header } from "@goshats/ui";
import { router } from "expo-router";
import { ArrowDown2, ArrowUp2, Call, MessageQuestion, Sms } from "iconsax-react-native";
import { useState } from "react";
import {
  Linking,
  Pressable,
  ScrollView,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

// ─── FAQ Data ─────────────────────────────────────────────────────────────────

const FAQ_SECTIONS = [
  {
    title: "Orders & Delivery",
    items: [
      {
        q: "How do I track my order?",
        a: "Open the order from the home screen or the Activity tab. Once a rider accepts, you can follow them live on the map.",
      },
      {
        q: "What do I do if my order is late?",
        a: "Open the order to see where your rider is, and call or message them from there. If you can't reach them, contact our support team.",
      },
      {
        q: "Can I cancel my order?",
        a: "Yes, until the rider reaches the pickup. Open the order and tap Cancel Order. If you paid by card, the money is returned to it.",
      },
      {
        q: "What if my item arrives damaged?",
        a: "Take a photo straight away. Then open the order, tap Report a problem and add the photo. We'll check what happened and answer you in the app.",
      },
    ],
  },
  {
    title: "Payments & Refunds",
    items: [
      {
        q: "What payment methods are accepted?",
        a: "Cash on delivery, and debit or credit cards. A card is only charged when a rider accepts. You can manage your saved cards from Profile → Manage Payments.",
      },
      {
        q: "How long do refunds take?",
        a: "If a delivery you paid for by card is cancelled, we send the money back automatically. Your bank can take up to 10 working days to show it.",
      },
      {
        q: "Is my payment information secure?",
        a: "Yes. You type your card details on Paystack's own secure page. GoShats never sees or keeps your card number.",
      },
    ],
  },
  {
    title: "Account",
    items: [
      {
        q: "How do I change my password?",
        a: "Go to Profile → Security. You can enter your current password and set a new one, or use the 'Send Reset Link' option if you've forgotten it.",
      },
      {
        q: "How do I delete my account?",
        a: "Go to Profile → Personal Information and scroll to the Account section. Tap 'Delete Account'. This action is permanent and cannot be undone.",
      },
    ],
  },
];

// ─── FAQ Item ─────────────────────────────────────────────────────────────────

const FaqItem = ({ q, a }: { q: string; a: string }) => {
  const [open, setOpen] = useState(false);

  return (
    <Pressable
      onPress={() => setOpen((v) => !v)}
      className="bg-white rounded-3xl shadow-sm border border-gray-100 px-6 py-4 active:bg-gray-50"
    >
      <View className="flex-row items-center justify-between gap-3">
        <Text className="font-sans-semibold text-[15px] text-gray-900 flex-1 leading-snug">
          {q}
        </Text>
        {open ? (
          <ArrowUp2 size={18} color="#006B3F" />
        ) : (
          <ArrowDown2 size={18} color="#9CA3AF" />
        )}
      </View>
      {open && (
        <Text className="font-sans text-sm text-gray-500 mt-2 leading-relaxed">
          {a}
        </Text>
      )}
    </Pressable>
  );
};

// ─── Screen ───────────────────────────────────────────────────────────────────

// Fallbacks keep support reachable if settings/app hasn't loaded yet.
const FALLBACK_SUPPORT_EMAIL = "Goshatlogistics@gmail.com";
const FALLBACK_SUPPORT_PHONE = "+2348139781449";

export default function HelpScreen() {
  const supportEmail =
    useAppSettingsStore((s) => s.settings?.supportEmail)?.trim() ||
    FALLBACK_SUPPORT_EMAIL;
  const supportPhone =
    useAppSettingsStore((s) => s.settings?.supportPhone)?.trim() ||
    FALLBACK_SUPPORT_PHONE;

  return (
    <SafeAreaView className="flex-1 bg-gray-50" edges={["top"]}>
      <Header title="Help Center" onBack={() => router.back()} />

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 60 }}
      >
        {/* ── FAQ Sections ── */}
        {FAQ_SECTIONS.map((section) => (
          <View key={section.title}>
            <Text className="font-sans-medium text-xs text-gray-400 uppercase tracking-widest px-6 mt-8 mb-2">
              {section.title}
            </Text>
            <View className="mx-6 gap-2">
              {section.items.map((item) => (
                <FaqItem key={item.q} q={item.q} a={item.a} />
              ))}
            </View>
          </View>
        ))}

        {/* ── Contact Support ── */}
        <Text className="font-sans-medium text-xs text-gray-400 uppercase tracking-widest px-6 mt-8 mb-2">
          Contact Support
        </Text>
        <View className="mx-6 gap-2">
          <Pressable
            onPress={() => Linking.openURL(`mailto:${supportEmail}`)}
            className="bg-white rounded-3xl shadow-sm border border-gray-100 flex-row items-center py-[18px] px-6 active:bg-gray-50"
          >
            <View className="w-12 h-12 rounded-full bg-primary/10 items-center justify-center mr-4">
              <Sms size={22} color="#006B3F" variant="TwoTone" />
            </View>
            <View className="flex-1">
              <Text className="font-sans-semibold text-base text-gray-900 mb-0.5">
                Email Support
              </Text>
              <Text className="font-sans text-sm text-gray-500">
                {supportEmail}
              </Text>
            </View>
          </Pressable>

          <Pressable
            onPress={() => Linking.openURL(`tel:${supportPhone}`)}
            className="bg-white rounded-3xl shadow-sm border border-gray-100 flex-row items-center py-[18px] px-6 active:bg-gray-50"
          >
            <View className="w-12 h-12 rounded-full bg-primary/10 items-center justify-center mr-4">
              <Call size={22} color="#006B3F" variant="TwoTone" />
            </View>
            <View className="flex-1">
              <Text className="font-sans-semibold text-base text-gray-900 mb-0.5">
                Call Us
              </Text>
              <Text className="font-sans text-sm text-gray-500">
                Mon – Sat, 8am – 8pm WAT
              </Text>
            </View>
          </Pressable>

          <Pressable
            onPress={() => Linking.openURL("https://www.goshats.com/contact")}
            className="bg-white rounded-3xl shadow-sm border border-gray-100 flex-row items-center py-[18px] px-6 active:bg-gray-50"
          >
            <View className="w-12 h-12 rounded-full bg-primary/10 items-center justify-center mr-4">
              <MessageQuestion size={22} color="#006B3F" variant="TwoTone" />
            </View>
            <View className="flex-1">
              <Text className="font-sans-semibold text-base text-gray-900 mb-0.5">
                Full FAQ
              </Text>
              <Text className="font-sans text-sm text-gray-500">
                www.goshats.com/contact
              </Text>
            </View>
          </Pressable>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
