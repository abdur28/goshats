import { Timestamp } from "firebase/firestore";

export type ReferralStatus = "pending" | "rewarded" | "expired" | "rejected";

/** referrals/{referredId}: written only by Cloud Functions. */
export interface Referral {
  id: string;
  referralCode: string;
  referrerId: string;
  referrerType: "customer" | "rider";
  referredId: string;
  status: ReferralStatus;
  rewardAmountKobo: number;
  rewardedAt: Timestamp | null;
  closedReason?: string;
  createdAt: Timestamp;
}
