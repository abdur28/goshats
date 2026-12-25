import { Timestamp } from "firebase/firestore";

export interface TierMultipliers {
  standard: number; // always 1.0
  premium: number; // e.g. 1.15
  express: number; // e.g. 1.25
}

export interface PremiumThreshold {
  minRating: number; // e.g. 4.7
  minTrips: number; // e.g. 500
}

export interface PricingSettings {
  baseFareKobo: number;
  perKmRateKobo: number;
  perStopFeeKobo: number;
  bookingFeePercent: number;
  minimumFareKobo: number;
  /**
   * Share of the fare the rider keeps, as a percentage. The remainder is the
   * platform's commission, on top of the booking fee. Read by payoutOnDelivery
   * and shown in the rider app's FAQ so the two can't drift apart.
   */
  riderSharePercent: number;
  surgeMultiplier: number;
  tipOptionsKobo: number[];

  tierMultipliers: TierMultipliers;
  premiumThreshold: PremiumThreshold;

  updatedAt: Timestamp;
  updatedBy: string;
}

export interface AppSettings {
  minimumCustomerAppVersion: string;
  minimumRiderAppVersion: string;
  maintenanceMode: boolean;
  maintenanceMessage: string;
  supportPhone: string;
  supportEmail: string;
  disputePhotoRetentionDays: number;
  /** Credits a customer earns per referral. 0 switches it off. */
  referralRewardKobo: number;
  /** Cash a rider earns per referral. Defaults to 100000; 0 switches it off. */
  riderReferralRewardKobo?: number;
  updatedAt: Timestamp;
}
