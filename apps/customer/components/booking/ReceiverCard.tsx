import { useAuthStore } from "@/store/auth-store";
import { useBookingStore } from "@/store/booking-store";
import { phoneSchema } from "@goshats/types";
import React from "react";
import { Pressable, Text, TextInput, View } from "react-native";

const inputStyle = {
  fontFamily: "PolySans-Neutral",
  fontSize: 14,
  color: "#111827",
  paddingVertical: 12,
};

/** Who the rider calls at the drop-off. */
export default function ReceiverCard() {
  const dropoff = useBookingStore((s) => s.dropoff);
  const setDropoff = useBookingStore((s) => s.setDropoff);
  const profile = useAuthStore((s) => s.userProfile);

  if (!dropoff) return null;

  const ownName = [profile?.otherName, profile?.surname].filter(Boolean).join(" ");
  const phoneTyped = dropoff.contactPhone.trim();
  const phoneWrong =
    phoneTyped.length >= 10 && !phoneSchema.safeParse(phoneTyped).success;

  return (
    <View className="mx-5 mt-4 bg-white rounded-[24px] border border-gray-100 shadow-sm p-5">
      <View className="flex-row items-center justify-between mb-3">
        <Text className="font-sans-bold text-sm text-gray-900">
          Who is receiving it?
        </Text>
        {!!profile?.phone && (
          <Pressable
            onPress={() =>
              setDropoff({
                ...dropoff,
                contactName: ownName,
                contactPhone: profile.phone,
              })
            }
            hitSlop={12}
            accessibilityRole="button"
            className="active:opacity-70"
          >
            <Text className="font-sans-medium text-sm text-primary">
              I am
            </Text>
          </Pressable>
        )}
      </View>

      <View className="bg-gray-50 rounded-full px-4 border border-gray-100 mb-2.5">
        <TextInput
          style={inputStyle}
          placeholder="Receiver's name"
          placeholderTextColor="#6B7280"
          value={dropoff.contactName}
          onChangeText={(contactName) => setDropoff({ ...dropoff, contactName })}
          autoCapitalize="words"
          maxLength={60}
        />
      </View>
      <View
        className={`bg-gray-50 rounded-full px-4 border ${phoneWrong ? "border-red-300" : "border-gray-100"}`}
      >
        <TextInput
          style={inputStyle}
          placeholder="Receiver's phone, e.g. 08012345678"
          placeholderTextColor="#6B7280"
          value={dropoff.contactPhone}
          onChangeText={(contactPhone) => setDropoff({ ...dropoff, contactPhone })}
          keyboardType="phone-pad"
          maxLength={20}
        />
      </View>
      <Text
        className={`font-sans text-xs mt-2 ml-1 ${phoneWrong ? "text-red-500" : "text-gray-500"}`}
      >
        {phoneWrong
          ? "Enter a valid phone number"
          : "The rider calls this number at the drop-off."}
      </Text>
    </View>
  );
}
