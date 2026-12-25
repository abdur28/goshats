import { useAuthStore } from "@/store/auth-store";
import { applyReferralCode, getMyReferrals } from "@goshats/firebase";
import { ReferralScreen } from "@goshats/ui";
import { router } from "expo-router";

export default function ReferralsScreen() {
  const creditsKobo = useAuthStore((s) => s.userProfile?.referralCredits ?? 0);

  return (
    <ReferralScreen
      audience="customer"
      load={getMyReferrals}
      applyCode={applyReferralCode}
      creditsKobo={creditsKobo}
      onBack={() => router.back()}
    />
  );
}
