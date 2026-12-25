import { Ionicons } from "@expo/vector-icons";
import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  Share,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Button } from "./button";
import { Header } from "./header";
import { Input } from "./input";
import { KeyboardAvoidingView } from "./keyboard-avoiding-view";

interface ReferralSummary {
  code: string;
  rewardKobo: number;
  requiredTrips: number;
  windowDays: number | null;
  canEnterCode: boolean;
  totalEarnedKobo: number;
  referrals: {
    id: string;
    name: string;
    status: "pending" | "rewarded" | "expired" | "rejected";
    completedTrips: number | null;
    rewardAmountKobo: number;
  }[];
}

interface ReferralScreenProps {
  audience: "customer" | "rider";
  load: () => Promise<ReferralSummary>;
  applyCode: (code: string) => Promise<void>;
  /** Customers only: credits left to spend. */
  creditsKobo?: number;
  onBack: () => void;
}

const naira = (kobo: number) => `₦${(kobo / 100).toLocaleString("en-NG")}`;

export function ReferralScreen({
  audience,
  load,
  applyCode,
  creditsKobo,
  onBack,
}: ReferralScreenProps) {
  const [data, setData] = useState<ReferralSummary | null>(null);
  const [failed, setFailed] = useState(false);
  const [entry, setEntry] = useState("");
  const [entryError, setEntryError] = useState("");
  const [applied, setApplied] = useState(false);
  const [saving, setSaving] = useState(false);
  const isRider = audience === "rider";

  const refresh = useCallback(async () => {
    setFailed(false);
    try {
      setData(await load());
    } catch {
      setFailed(true);
    }
  }, [load]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const handleShare = async () => {
    if (!data) return;
    try {
      await Share.share({
        message: isRider
          ? `Ride with GoShats and earn on your own schedule. Enter my referral code ${data.code} when you apply in the GoShats Rider app.`
          : `Send packages with GoShats. Enter my referral code ${data.code} when you create your account in the GoShats app.`,
      });
    } catch {
      // dismissed
    }
  };

  const handleApply = async () => {
    if (!entry.trim()) {
      setEntryError("Enter a referral code.");
      return;
    }
    setSaving(true);
    setEntryError("");
    try {
      await applyCode(entry);
      setApplied(true);
    } catch (error: any) {
      // Only our own messages are written for people to read.
      const ours = ["not-found", "invalid-argument", "failed-precondition"].some(
        (code) => error?.code === `functions/${code}`,
      );
      setEntryError(ours ? error.message : "Could not save the code. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const steps = data && [
    {
      title: isRider ? "Invite a rider" : "Invite a friend",
      desc: `Share your code. They enter it when they ${isRider ? "apply" : "create their account"}.`,
    },
    {
      title: isRider ? `They complete ${data.requiredTrips} deliveries` : "They send a package",
      desc: isRider
        ? `Deliveries paid online count. They have ${data.windowDays} days after approval, and need a bank account added.`
        : "Their first delivery paid online counts. Cash deliveries don't.",
    },
    {
      title: `You earn ${naira(data.rewardKobo)}`,
      desc: isRider
        ? "It is added to your balance within a day, ready to withdraw. Up to 10 rewards are paid each month; any extra are paid the next month."
        : "It is added to your credits within a day, to use on your next order.",
    },
  ];

  const statusText = (r: ReferralSummary["referrals"][number]) => {
    if (r.status === "rewarded") return `+${naira(r.rewardAmountKobo)}`;
    if (r.status === "expired") return "Time ran out";
    if (r.status === "rejected") return "Not eligible";
    return isRider ? `${r.completedTrips ?? 0} of ${data?.requiredTrips} deliveries` : "Waiting";
  };

  const label = (text: string) => (
    <Text className="font-sans-medium text-xs text-gray-400 uppercase tracking-widest px-6 mt-8 mb-2">
      {text}
    </Text>
  );

  return (
    <SafeAreaView className="flex-1 bg-gray-50" edges={["top"]}>
      <Header title={isRider ? "Refer a Rider" : "Referrals & Rewards"} onBack={onBack} />
      {!data ? (
        <View className="flex-1 items-center justify-center px-8">
          {failed ? (
            <>
              <Text className="font-sans text-base text-gray-500 text-center mb-4">
                Could not load your referrals. Check your connection and try again.
              </Text>
              <Button title="Try again" onPress={refresh} />
            </>
          ) : (
            <ActivityIndicator color="#006B3F" />
          )}
        </View>
      ) : (
        <KeyboardAvoidingView className="flex-1" automaticOffset>
          <ScrollView
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingBottom: 60 }}
          >
            <View className="mx-6 mt-6 bg-primary rounded-3xl px-6 py-6">
              <Text className="font-sans text-sm text-white/70 mb-1">
                {isRider ? "Earned from referrals" : "Available credits"}
              </Text>
              <Text className="font-sans-bold text-4xl text-white">
                {naira(isRider ? data.totalEarnedKobo : (creditsKobo ?? 0))}
              </Text>
              {!isRider && (
                <Text className="font-sans text-sm text-white/70 mt-1">
                  Turn on credits when you place an order
                </Text>
              )}
            </View>

            {data.rewardKobo > 0 ? (
              <>
                {label("Your code")}
                <View className="mx-6 bg-white rounded-3xl border border-gray-100 px-6 py-5">
                  <Text
                    selectable
                    className="font-sans-bold text-3xl text-primary tracking-widest text-center"
                  >
                    {data.code}
                  </Text>
                  <Text className="font-sans text-sm text-gray-500 text-center mt-1">
                    Press and hold the code to copy it
                  </Text>
                  <Pressable
                    onPress={handleShare}
                    accessibilityRole="button"
                    className="mt-5 bg-primary rounded-full py-4 items-center active:opacity-80 flex-row justify-center gap-2"
                  >
                    <Ionicons name="share-social-outline" size={20} color="#fff" />
                    <Text className="font-sans-bold text-base text-white">Share your code</Text>
                  </Pressable>
                </View>
              </>
            ) : (
              <Text className="font-sans text-base text-gray-500 text-center px-8 mt-8">
                Referral rewards are paused right now.
              </Text>
            )}

            {data.rewardKobo > 0 && data.canEnterCode && (
              <>
                {label("Were you referred?")}
                <View className="mx-6 bg-white rounded-3xl border border-gray-100 px-6 py-5">
                  {applied ? (
                    <Text className="font-sans-medium text-base text-primary">
                      Code saved. Thank you!
                    </Text>
                  ) : (
                    <>
                      <Input
                        placeholder={isRider ? "Rider's code" : "Friend's code"}
                        autoCapitalize="characters"
                        autoCorrect={false}
                        maxLength={12}
                        value={entry}
                        onChangeText={(text) => {
                          setEntry(text);
                          setEntryError("");
                        }}
                        error={entryError}
                      />
                      <Button title="Save code" loading={saving} onPress={handleApply} />
                    </>
                  )}
                </View>
              </>
            )}

            {data.referrals.length > 0 && (
              <>
                {label(isRider ? "Riders you referred" : "Friends you referred")}
                <View className="mx-6 bg-white rounded-3xl border border-gray-100 px-6">
                  {data.referrals.map((r, i) => (
                    <View
                      key={r.id}
                      className={`flex-row items-center justify-between py-4 ${i > 0 ? "border-t border-gray-100" : ""}`}
                    >
                      <Text
                        numberOfLines={1}
                        className="font-sans-medium text-base text-gray-900 flex-1 mr-3"
                      >
                        {r.name}
                      </Text>
                      <Text
                        className={`text-sm ${r.status === "rewarded" ? "font-sans-bold text-primary" : "font-sans text-gray-500"}`}
                      >
                        {statusText(r)}
                      </Text>
                    </View>
                  ))}
                </View>
              </>
            )}

            {data.rewardKobo > 0 && steps && (
              <>
                {label("How it works")}
                <View className="mx-6 bg-white rounded-3xl border border-gray-100 px-6 py-2">
                  {steps.map((step, i) => (
                    <View key={step.title} className="flex-row py-3">
                      <View className="w-8 h-8 rounded-full bg-primary items-center justify-center mr-4">
                        <Text className="font-sans-bold text-sm text-white">{i + 1}</Text>
                      </View>
                      <View className="flex-1">
                        <Text className="font-sans-medium text-base text-gray-900 mb-0.5">
                          {step.title}
                        </Text>
                        <Text className="font-sans text-sm text-gray-500">{step.desc}</Text>
                      </View>
                    </View>
                  ))}
                </View>
              </>
            )}
          </ScrollView>
        </KeyboardAvoidingView>
      )}
    </SafeAreaView>
  );
}
