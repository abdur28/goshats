import { applyReferralCode, getMyReferrals } from "@goshats/firebase";
import { ReferralScreen } from "@goshats/ui";
import { router } from "expo-router";

export default function ReferralsScreen() {
  return (
    <ReferralScreen
      audience="rider"
      load={getMyReferrals}
      applyCode={applyReferralCode}
      onBack={() => router.back()}
    />
  );
}
