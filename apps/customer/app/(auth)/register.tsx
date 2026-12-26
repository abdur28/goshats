import { requestOTP, verifyOTP, type OtpFailureReason } from "@/lib/otp";
import { Ionicons } from "@expo/vector-icons";
import { loadOrCreateProfile } from "@/lib/user-profile";
import { useAuthStore } from "@/store/auth-store";
import { applyReferralCode, registerOrResume, signOutUser } from "@goshats/firebase";
import { registerSchema } from "@goshats/types";
import { Button, Input, KeyboardAvoidingView } from "@goshats/ui";
import { zodResolver } from "@hookform/resolvers/zod";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect, useRef, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import {
  Alert,
  Linking,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { z } from "zod";

const registerFormSchema = registerSchema
  .extend({
    confirmPassword: z.string().min(1, "Please confirm your password"),
    referralCode: z.string().optional(),
  })
  .refine((d) => d.password === d.confirmPassword, {
    message: "Passwords do not match",
    path: ["confirmPassword"],
  });

type RegisterFormInput = z.infer<typeof registerFormSchema>;

function getFirebaseErrorMessage(code: string): string {
  switch (code) {
    case "auth/email-already-in-use":
      return "An account with this email already exists.";
    case "auth/invalid-email":
      return "Invalid email address.";
    case "auth/weak-password":
      return "Password is too weak.";
    case "auth/network-request-failed":
      return "No connection. Check your internet and try again.";
    case "wrong_role":
      return "This email belongs to a rider account. Please use another one.";
    case "account_suspended":
      return "This account has been suspended. Please contact support.";
    default:
      return "Something went wrong. Please try again.";
  }
}

function getCodeErrorMessage(reason?: OtpFailureReason): string {
  switch (reason) {
    case "expired":
    case "not_found":
    case "already_used":
      return "This code no longer works. Tap resend to get a new one.";
    case "too_many_attempts":
      return "Too many wrong tries. Tap resend to get a new code.";
    case "server_error":
      return "We couldn't check the code. Check your internet and try again.";
    default:
      return "Wrong code. Please check the email and try again.";
  }
}

function getSendErrorMessage(reason: string): string {
  switch (reason) {
    case "email_in_use":
      return "An account with this email already exists. Sign in instead.";
    case "too_many_requests":
      return "Too many codes requested. Please wait a minute and try again.";
    default:
      return "We couldn't send the code. Check your internet and try again.";
  }
}

// The account already exists by the time the code is checked, so a wrong code
// must not look like a failed signup. It can be entered again later.
async function saveReferralCode(code?: string) {
  if (!code?.trim()) return;
  try {
    await applyReferralCode(code);
  } catch {
    Alert.alert(
      "Referral code not saved",
      "Your account is ready. You can enter the code again in Profile, under Referrals & Rewards.",
    );
  }
}

export default function RegisterScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  // Android resizes the window when the keyboard opens, so this has to be a
  // hook — a module-scope Dimensions.get() would keep the hero at 15% of the
  // full screen and eat a third of what is left to scroll in.
  const { height: screenHeight } = useWindowDimensions();
  const [loading, setLoading] = useState(false);
  const [firebaseError, setFirebaseError] = useState("");

  // OTP step state
  const [step, setStep] = useState<"form" | "otp">("form");
  const [pendingData, setPendingData] = useState<RegisterFormInput | null>(
    null,
  );
  const [otpDigits, setOtpDigits] = useState(["", "", "", "", "", ""]);
  const [otpLoading, setOtpLoading] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const verifiedEmail = useRef<string | null>(null);
  const otpRefs = [
    useRef<TextInput>(null),
    useRef<TextInput>(null),
    useRef<TextInput>(null),
    useRef<TextInput>(null),
    useRef<TextInput>(null),
    useRef<TextInput>(null),
  ];

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const t = setTimeout(() => setResendCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [resendCooldown]);

  const {
    control,
    handleSubmit,
    formState: { errors },
  } = useForm<RegisterFormInput>({
    resolver: zodResolver(registerFormSchema),
    defaultValues: { countryCode: "NG" },
  });

  const onSubmit = async (data: RegisterFormInput) => {
    setLoading(true);
    setFirebaseError("");
    try {
      // The backend generates, stores and emails the code — the app never
      // holds it.
      await requestOTP(data.email);
      setPendingData(data);
      setOtpDigits(["", "", "", "", "", ""]);
      setResendCooldown(60);
      setStep("otp");
    } catch (err: any) {
      setFirebaseError(getSendErrorMessage(err?.message));
    } finally {
      setLoading(false);
    }
  };

  const handleOtpChange = (value: string, index: number) => {
    const digit = value.replace(/[^0-9]/g, "").slice(-1);
    const next = [...otpDigits];
    next[index] = digit;
    setOtpDigits(next);
    if (digit && index < 5) {
      otpRefs[index + 1].current?.focus();
    }
  };

  const handleOtpKeyPress = (key: string, index: number) => {
    if (key === "Backspace" && !otpDigits[index] && index > 0) {
      otpRefs[index - 1].current?.focus();
    }
  };

  const handleResend = async () => {
    if (!pendingData || resendCooldown > 0) return;
    setFirebaseError("");
    try {
      await requestOTP(pendingData.email);
      setOtpDigits(["", "", "", "", "", ""]);
      setResendCooldown(60);
      otpRefs[0].current?.focus();
    } catch (err: any) {
      setFirebaseError(getSendErrorMessage(err?.message));
    }
  };

  const onVerify = async () => {
    if (!pendingData) return;
    const code = otpDigits.join("");
    if (code.length !== 6) {
      setFirebaseError("Please enter all 6 digits.");
      return;
    }
    const store = useAuthStore.getState();
    let signedIn = false;
    setOtpLoading(true);
    setFirebaseError("");
    try {
      // A code works once, so don't spend it again when a later step failed.
      if (verifiedEmail.current !== pendingData.email) {
        const { valid, reason } = await verifyOTP(pendingData.email, code);
        if (!valid) {
          setFirebaseError(getCodeErrorMessage(reason));
          return;
        }
        verifiedEmail.current = pendingData.email;
      }

      store.setSigningUp(true);
      const { user, isNew } = await registerOrResume(
        pendingData.email,
        pendingData.password,
      );
      signedIn = true;
      // Already E.164 — the schema normalized it.
      const profile = await loadOrCreateProfile(user, pendingData);
      if (isNew) await saveReferralCode(pendingData.referralCode);
      store.setUser(user);
      store.setUserProfile(profile);
      router.replace("/(root)/" as any);
    } catch (err: any) {
      // They can press the button again: it carries on where it stopped.
      if (signedIn) await signOutUser().catch(() => {});
      setFirebaseError(getFirebaseErrorMessage(err?.code || err?.message));
    } finally {
      store.setSigningUp(false);
      setOtpLoading(false);
    }
  };

  return (
    <KeyboardAvoidingView className="flex-1 bg-white">
      <StatusBar style="light" />

      {/* Hero with back button */}
      <View
        className="overflow-hidden"
        style={{ height: screenHeight * 0.15 }}
      >
        <Image
          source={require("@/assets/images/background.png")}
          style={{ width: "100%", height: "100%" }}
          contentFit="cover"
        />
        <LinearGradient
          colors={["transparent", "rgba(255,255,255,0.4)", "#FFFFFF"]}
          locations={[0.1, 0.8, 1]}
          style={{
            position: "absolute",
            bottom: 0,
            left: 0,
            right: 0,
            height: "60%",
          }}
        />
        <Pressable
          onPress={() => {
            if (step === "otp") {
              setStep("form");
              setFirebaseError("");
            } else {
              router.back();
            }
          }}
          className="absolute w-10 h-10 rounded-full bg-black/20 items-center justify-center active:opacity-70"
          style={{ top: insets.top + 12, left: 24 }}
        >
          <Ionicons name="chevron-back" size={22} color="#FFFFFF" />
        </Pressable>
      </View>

      {/* Content */}
      <ScrollView
        className="flex-1 pt-10"
        contentContainerStyle={{
          paddingBottom: Math.max(insets.bottom, 32),
          paddingHorizontal: 28,
        }}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {step === "form" ? (
          <>
            {/* Heading */}
            <View className="mb-8">
              <Text className="text-[28px] leading-[36px] font-sans-bold text-gray-900 mb-2">
                Create account
              </Text>
              <Text className="text-[15px] font-sans text-gray-400">
                Join GoShats and start sending packages
              </Text>
            </View>

            {/* Form */}
            <View>
              <View className="flex-row gap-3">
                <View className="flex-1">
                  <Controller
                    control={control}
                    name="surname"
                    render={({ field: { onChange, onBlur, value } }) => (
                      <Input
                        label="Surname"
                        placeholder="Doe"
                        autoCapitalize="words"
                        onChangeText={onChange}
                        onBlur={onBlur}
                        value={value}
                        error={errors.surname?.message}
                      />
                    )}
                  />
                </View>
                <View className="flex-1">
                  <Controller
                    control={control}
                    name="otherName"
                    render={({ field: { onChange, onBlur, value } }) => (
                      <Input
                        label="Other name"
                        placeholder="John"
                        autoCapitalize="words"
                        onChangeText={onChange}
                        onBlur={onBlur}
                        value={value}
                        error={errors.otherName?.message}
                      />
                    )}
                  />
                </View>
              </View>

              <Controller
                control={control}
                name="phone"
                render={({ field: { onChange, onBlur, value } }) => (
                  <Input
                    label="Phone number"
                    placeholder="08012345678"
                    keyboardType="phone-pad"
                    autoComplete="tel"
                    leftIcon="call-outline"
                    onChangeText={onChange}
                    onBlur={onBlur}
                    value={value}
                    error={errors.phone?.message}
                  />
                )}
              />

              <Controller
                control={control}
                name="email"
                render={({ field: { onChange, onBlur, value } }) => (
                  <Input
                    label="Email address"
                    placeholder="you@example.com"
                    keyboardType="email-address"
                    autoCapitalize="none"
                    autoComplete="email"
                    leftIcon="mail-outline"
                    onChangeText={onChange}
                    onBlur={onBlur}
                    value={value}
                    error={errors.email?.message}
                  />
                )}
              />

              <Controller
                control={control}
                name="password"
                render={({ field: { onChange, onBlur, value } }) => (
                  <Input
                    label="Password"
                    placeholder="Min. 8 chars, 1 uppercase, 1 number"
                    secureTextEntry
                    autoComplete="new-password"
                    leftIcon="lock-closed-outline"
                    onChangeText={onChange}
                    onBlur={onBlur}
                    value={value}
                    error={errors.password?.message}
                  />
                )}
              />

              <Controller
                control={control}
                name="confirmPassword"
                render={({ field: { onChange, onBlur, value } }) => (
                  <Input
                    label="Confirm password"
                    placeholder="Re-enter your password"
                    secureTextEntry
                    autoComplete="new-password"
                    leftIcon="lock-closed-outline"
                    onChangeText={onChange}
                    onBlur={onBlur}
                    value={value}
                    error={errors.confirmPassword?.message}
                  />
                )}
              />

              <Controller
                control={control}
                name="referralCode"
                render={({ field: { onChange, onBlur, value } }) => (
                  <Input
                    label="Referral code (optional)"
                    placeholder="Enter a code if you have one"
                    autoCapitalize="characters"
                    autoCorrect={false}
                    maxLength={12}
                    leftIcon="gift-outline"
                    onChangeText={onChange}
                    onBlur={onBlur}
                    value={value}
                  />
                )}
              />

              {firebaseError ? (
                <View className="bg-red-50 border border-red-100 rounded-2xl px-5 py-3.5 mb-4 flex-row items-center gap-2">
                  <Ionicons
                    name="alert-circle-outline"
                    size={16}
                    color="#EF4444"
                  />
                  <Text className="text-sm font-sans text-danger flex-1">
                    {firebaseError}
                  </Text>
                </View>
              ) : null}

              <Button
                title="Continue"
                variant="primary"
                size="lg"
                loading={loading}
                onPress={handleSubmit(onSubmit)}
              />

              <Text className="text-xs leading-[18px] font-sans text-gray-400 text-center mt-4">
                By creating an account you agree to our{" "}
                <Text
                  onPress={() =>
                    Linking.openURL("https://www.goshats.com/terms")
                  }
                  className="font-sans-medium text-gray-700 underline"
                >
                  Terms of Use
                </Text>{" "}
                and{" "}
                <Text
                  onPress={() =>
                    Linking.openURL("https://www.goshats.com/privacy")
                  }
                  className="font-sans-medium text-gray-700 underline"
                >
                  Privacy Policy
                </Text>
              </Text>
            </View>
          </>
        ) : (
          <>
            {/* OTP Step */}
            <View className="mb-8">
              <Text className="text-[28px] leading-[36px] font-sans-bold text-gray-900 mb-2">
                Check your email
              </Text>
              <Text className="text-[15px] font-sans text-gray-400 leading-6">
                We sent a 6-digit code to{"\n"}
                <Text className="font-sans-medium text-gray-700">
                  {pendingData?.email}
                </Text>
              </Text>
            </View>

            {/* OTP Digit Boxes */}
            <View className="flex-row justify-between mb-8">
              {otpDigits.map((digit, i) => (
                <TextInput
                  key={i}
                  ref={otpRefs[i]}
                  value={digit}
                  onChangeText={(v) => handleOtpChange(v, i)}
                  onKeyPress={({ nativeEvent }) =>
                    handleOtpKeyPress(nativeEvent.key, i)
                  }
                  keyboardType="number-pad"
                  maxLength={2}
                  selectTextOnFocus
                  style={{
                    width: 44,
                    height: 56,
                    borderWidth: 1.5,
                    borderColor: digit ? "#006B3F" : "#E5E7EB",
                    borderRadius: 12,
                    backgroundColor: digit ? "#F0FBF5" : "#FFFFFF",
                    textAlign: "center",
                    fontSize: 22,
                    fontFamily: "PolySans-Bulky",
                    color: "#111827",
                  }}
                />
              ))}
            </View>

            {firebaseError ? (
              <View className="bg-red-50 border border-red-100 rounded-2xl px-5 py-3.5 mb-4 flex-row items-center gap-2">
                <Ionicons
                  name="alert-circle-outline"
                  size={16}
                  color="#EF4444"
                />
                <Text className="text-sm font-sans text-danger flex-1">
                  {firebaseError}
                </Text>
              </View>
            ) : null}

            <Button
              title="Verify & Create Account"
              variant="primary"
              size="lg"
              loading={otpLoading}
              onPress={onVerify}
            />

            <View className="flex-row justify-center items-center mt-6">
              <Text className="text-sm font-sans text-gray-400">
                Didn&apos;t receive a code?{" "}
              </Text>
              <Pressable onPress={handleResend} disabled={resendCooldown > 0}>
                <Text
                  className={`text-sm font-sans-semibold ${
                    resendCooldown > 0 ? "text-gray-400" : "text-primary"
                  }`}
                >
                  {resendCooldown > 0
                    ? `Resend in ${resendCooldown}s`
                    : "Resend"}
                </Text>
              </Pressable>
            </View>
          </>
        )}

        {/* Footer */}
        {step === "form" && (
          <View className="flex-row justify-center items-center mt-8">
            <Text className="text-sm font-sans text-gray-400">
              Already have an account?{" "}
            </Text>
            <Pressable onPress={() => router.push("/(auth)/sign-in" as any)}>
              <Text className="text-sm font-sans-semibold text-primary">
                Sign in
              </Text>
            </Pressable>
          </View>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
