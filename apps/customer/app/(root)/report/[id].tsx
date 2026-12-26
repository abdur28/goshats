import { COLORS } from "@/constants/theme";
import { PROBLEM_REASONS } from "@/lib/problems";
import { useAuthStore } from "@/store/auth-store";
import { callableMessage, reportProblem, uploadDisputePhoto } from "@goshats/firebase";
import type { DisputeReason } from "@goshats/types";
import { Header, KeyboardAvoidingView } from "@goshats/ui";
import * as ImagePicker from "expo-image-picker";
import { router, useLocalSearchParams } from "expo-router";
import { CloseCircle, Gallery, TickCircle } from "iconsax-react-native";
import { useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Image,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";

const MIN_LENGTH = 10;

export default function ReportProblemScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const uid = useAuthStore((s) => s.user?.uid);
  const insets = useSafeAreaInsets();
  const [reason, setReason] = useState<DisputeReason | null>(null);
  const [description, setDescription] = useState("");
  const [photo, setPhoto] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const canSend = !!reason && description.trim().length >= MIN_LENGTH && !sending;

  const pickPhoto = async () => {
    // The system photo picker needs no permission of its own.
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: "images",
      quality: 0.6,
    });
    if (!result.canceled) setPhoto(result.assets[0].uri);
  };

  const handleSend = async () => {
    if (!canSend || !reason || !uid) return;
    setSending(true);
    try {
      const photoUrl = photo ? await uploadDisputePhoto(id, uid, photo) : null;
      await reportProblem({ orderId: id, reason, description: description.trim(), photoUrl });
      Alert.alert("Report sent", "We will look into it and send you an answer in the app.", [
        { text: "OK", onPress: () => router.back() },
      ]);
    } catch (error: any) {
      // An upload error is technical; the function's messages are not.
      const fromServer = String(error?.code ?? "").startsWith("functions/");
      Alert.alert("Couldn't send your report", callableMessage(fromServer ? error : null));
    } finally {
      setSending(false);
    }
  };

  return (
    <SafeAreaView className="flex-1 bg-gray-50" edges={["top"]}>
      <KeyboardAvoidingView className="flex-1">
        <Header title="Report a problem" onBack={() => router.back()} />
        <ScrollView
          className="flex-1"
          contentContainerStyle={{ padding: 20, paddingBottom: 40 }}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <Text className="font-sans-bold text-base text-gray-900 mb-3">
            What went wrong?
          </Text>
          <View className="bg-white rounded-[24px] border border-gray-100 px-5">
            {PROBLEM_REASONS.map(({ value, label }, i) => (
              <Pressable
                key={value}
                onPress={() => setReason(value)}
                accessibilityRole="radio"
                accessibilityState={{ checked: reason === value }}
                className={`flex-row items-center py-4 active:opacity-70 ${i > 0 ? "border-t border-gray-100" : ""}`}
              >
                <Text className="flex-1 font-sans-medium text-[15px] text-gray-900">
                  {label}
                </Text>
                {reason === value ? (
                  <TickCircle size={24} color={COLORS.primary} variant="Bold" />
                ) : (
                  <View className="w-[22px] h-[22px] rounded-full border-2 border-gray-200" />
                )}
              </Pressable>
            ))}
          </View>

          <Text className="font-sans-bold text-base text-gray-900 mt-7 mb-3">
            What happened?
          </Text>
          <TextInput
            className="bg-white rounded-[24px] border border-gray-100"
            style={{
              fontFamily: "PolySans-Neutral",
              fontSize: 15,
              color: "#111827",
              padding: 18,
              minHeight: 120,
              textAlignVertical: "top",
            }}
            placeholder="Tell us in a sentence or two"
            placeholderTextColor="#9CA3AF"
            value={description}
            onChangeText={setDescription}
            multiline
            maxLength={1000}
          />

          {photo ? (
            <View className="mt-4 self-start">
              <Image
                source={{ uri: photo }}
                style={{ width: 112, height: 112, borderRadius: 20 }}
                accessibilityLabel="The photo you added"
              />
              <Pressable
                onPress={() => setPhoto(null)}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel="Remove photo"
                className="absolute -top-2 -right-2 bg-white rounded-full"
              >
                <CloseCircle size={28} color="#374151" variant="Bold" />
              </Pressable>
            </View>
          ) : (
            <Pressable
              onPress={pickPhoto}
              accessibilityRole="button"
              className="mt-4 flex-row items-center justify-center bg-white rounded-full border border-gray-200 py-4 active:opacity-80"
            >
              <Gallery size={20} color={COLORS.primary} variant="Bold" />
              <Text className="font-sans-semibold text-sm text-primary ml-2">
                Add a photo (optional)
              </Text>
            </Pressable>
          )}
        </ScrollView>

        <View
          className="px-5 pt-4 bg-gray-50 border-t border-gray-100"
          style={{ paddingBottom: insets.bottom + 16 }}
        >
          <Pressable
            onPress={handleSend}
            disabled={!canSend}
            accessibilityRole="button"
            accessibilityState={{ disabled: !canSend }}
            className={`py-4 rounded-full items-center ${canSend || sending ? "bg-primary active:opacity-80" : "bg-gray-200"}`}
          >
            {sending ? (
              <ActivityIndicator color="#FFFFFF" />
            ) : (
              <Text
                className={`font-sans-bold text-base ${canSend ? "text-white" : "text-gray-400"}`}
              >
                Send report
              </Text>
            )}
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
