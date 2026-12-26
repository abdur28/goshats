import { SUPPORT_EMAIL, SUPPORT_PHONE, SUPPORT_PHONE_DISPLAY } from "@/constants/app";
import { useAppSettingsStore } from "@/store/app-settings-store";
import { usePricingStore } from "@/store/pricing-store";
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

/**
 * Built from settings/pricing rather than hardcoded: the share quoted here has
 * to be the same number payoutOnDelivery pays from, or the app promises riders
 * a split the server doesn't honour. It said 85% while the server paid 100%.
 */
const buildFaqSections = (riderSharePercent: number | null) => [
  {
    title: "Earnings & Payments",
    items: [
      {
        q: "How are my earnings calculated?",
        a:
          "Each fare is a base price plus the distance and any extra stops." +
          (riderSharePercent === null
            ? ""
            : ` You keep ${riderSharePercent}% of each delivery fare.`),
      },
      {
        q: "When do I get paid?",
        a: "For deliveries paid by card, your share goes to your bank account right after you deliver. For cash deliveries, you collect the money yourself. If you haven't added a bank account, your share waits in Earnings until you withdraw it.",
      },
      {
        q: "What if a customer cancels?",
        a: "The delivery stops and you can take new requests straight away. Customers can't cancel once you have arrived at the pickup.",
      },
    ],
  },
  {
    title: "Deliveries",
    items: [
      {
        q: "How do I accept multiple orders?",
        a: "You carry one delivery at a time. New requests come in once you finish the current one.",
      },
      {
        q: "What if the customer is unreachable?",
        a: "Wait at the drop-off location for 10 minutes and attempt to call them at least 3 times. If they are still unreachable, contact support.",
      },
    ],
  },
  {
    title: "Account",
    items: [
      {
        q: "How do I update my vehicle?",
        a: "Go to Profile → Vehicle Details. Upload the new papers under Documents & Verification too.",
      },
      {
        q: "Why was my account suspended?",
        a: "This can happen after serious customer complaints or when your documents are missing or expired. Contact support to find out why.",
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

export default function HelpScreen() {
  // Null until settings/pricing loads — the FAQ then omits the share sentence
  // rather than quoting a number that might be wrong.
  const riderSharePercent = usePricingStore(
    (s) => s.settings?.riderSharePercent ?? null,
  );
  const faqSections = buildFaqSections(riderSharePercent);

  // settings/app is authoritative; the constants stay as fallbacks for when it
  // hasn't loaded yet.
  const supportEmail =
    useAppSettingsStore((s) => s.settings?.supportEmail)?.trim() || SUPPORT_EMAIL;
  const supportPhone =
    useAppSettingsStore((s) => s.settings?.supportPhone)?.trim() || SUPPORT_PHONE;
  const supportPhoneDisplay =
    supportPhone === SUPPORT_PHONE ? SUPPORT_PHONE_DISPLAY : supportPhone;

  return (
    <SafeAreaView className="flex-1 bg-gray-50" edges={["top"]}>
      <Header title="Help Center" onBack={() => router.back()} />

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 60 }}
      >
        {/* ── FAQ Sections ── */}
        {faqSections.map((section) => (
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
                {supportPhoneDisplay} · Mon – Sat, 8am – 8pm WAT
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
