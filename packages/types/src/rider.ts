import { Timestamp } from "firebase/firestore";

export type RiderTier = "standard" | "premium" | "express";
export type VehicleType = "motorcycle" | "bicycle" | "car" | "van";
export type RiderStatus = "pending" | "approved" | "suspended";

export interface Rider {
  uid: string;

  // Personal info
  surname: string;
  otherName: string;
  email: string;
  phone: string; // "+234XXXXXXXXXX"
  profilePhotoUrl: string | null;

  // Documents (legacy flat fields — new uploads use riders/{uid}/documents subcollection)
  identityDocumentUrl?: string | null;
  vehicleDocumentUrl?: string | null;

  // Vehicle
  vehicleType: VehicleType;
  vehiclePlate: string; // "ABJ2847"
  vehicleModel: string; // "Toyota Camry"
  vehicleColor: string;
  vehicleYear: number;

  // Real-time location
  currentLocation: {
    latitude: number;
    longitude: number;
  } | null;
  geohash: string | null;

  // Availability
  // The rider's own choice (the switch). Absent until an app from 1.3.0 on
  // writes it; read it as `wantsOnline ?? isOnline`.
  wantsOnline?: boolean;
  // Whether customers can see them: wantsOnline AND the phone reported lately.
  isOnline: boolean;
  lastSeenAt?: Timestamp | null;
  // Why the server switched the rider off; null once they go online again.
  offlineReason?: "unreachable" | "missed_request" | null;
  isAvailable: boolean; // false when actively on a delivery

  // Single-device session enforcement: id of the device currently holding the
  // active session. If a rider signs in on a second device, the older session
  // detects the mismatch via its rider-doc listener and signs itself out.
  activeDeviceId?: string | null;

  // Account status
  status: RiderStatus;

  // Performance tier
  tier: RiderTier;

  // Aggregate stats
  totalTrips: number;
  totalEarningsKobo: number;         // Lifetime earnings
  withdrawableBalanceKobo: number;   // Amount to be payout (wallet balance)
  processingPayoutsKobo: number;     // To be payouts (locked in transit)
  completedPayoutsKobo: number;      // Payout amounts (lifetime withdrawn)
  averageRating: number; // 1.0-5.0
  totalRatings: number;

  // Set by the getMyReferrals Cloud Function the first time it is needed
  referralCode?: string;

  // Push notifications
  fcmTokens: string[];

  // Notification preferences
  notifyPush?: boolean;
  notifyEmail?: boolean;
  notifySms?: boolean;
  notifyNewsletter?: boolean;

  createdAt: Timestamp;
  updatedAt: Timestamp;
}

/**
 * riderProfiles/{uid}
 * What customers can see of a rider, kept up to date by the server. Everything
 * else on riders/{uid} is private to the rider.
 */
export type RiderProfile = Pick<
  Rider,
  | "uid"
  | "surname"
  | "otherName"
  | "profilePhotoUrl"
  | "vehicleType"
  | "vehiclePlate"
  | "vehicleModel"
  | "vehicleColor"
  | "status"
  | "tier"
  | "averageRating"
  | "totalRatings"
  | "totalTrips"
  | "isOnline"
  | "isAvailable"
  | "currentLocation"
  | "geohash"
>;

/**
 * riders/{uid}/payoutDetails/{id}
 * Bank accounts added by the rider for receiving earnings.
 * accountNumber is AES-256-CBC encrypted by the savePayoutDetail Cloud Function.
 */
export interface PayoutDetail {
  id: string;
  bankName: string;
  bankCode: string;
  accountNumber: string;  // stored as "v2:ivHex:ciphertextHex" — encrypted
  accountNumberLast4?: string; // for display; absent on accounts saved before server-side encryption
  accountName: string;    // verified account name from Paystack /bank/resolve
  isPrimary: boolean;
  paystackRecipientCode?: string | null; // set by Cloud Function when payout is created
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

/**
 * riders/{uid}/documents/{id}
 * Verification documents uploaded by the rider (ID, vehicle docs, insurance, etc.)
 * Stored in Firebase Storage under rider-documents/{uid}/
 */
export type RiderDocumentType =
  | "identity"        // Government-issued ID, NIN slip, Driver's licence
  | "vehicle_reg"     // Vehicle registration / licence
  | "insurance"       // Vehicle insurance certificate
  | "roadworthiness"  // Roadworthiness certificate
  | "other";          // Any other supporting document

export type RiderDocumentStatus = "pending" | "approved" | "rejected";

export interface RiderDocument {
  id: string;
  type: RiderDocumentType;
  label: string;              // human-readable e.g. "Driver's Licence"
  storageUrl: string;         // Firebase Storage download URL
  storagePath: string;        // Firebase Storage path (for deletion)
  status: RiderDocumentStatus;
  rejectionReason?: string | null; // set by admin when status = "rejected"
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

/**
 * rider_payouts/{id}
 * Logs all automatic and manual payout transfers to the rider.
 * This is the financial ledger receipt equivalent for the rider's withdrawals.
 */
export type PayoutStatus = "processing" | "completed" | "failed";

export interface RiderPayout {
  id: string;
  riderId: string;
  orderId?: string | null; // Null if it was a manual bulk withdrawal
  amountKobo: number;
  status: PayoutStatus;
  paystackTransferCode?: string | null;
  paystackTransferReference?: string | null;
  failureReason?: string | null; // if status === 'failed'
  createdAt: Timestamp;
  updatedAt: Timestamp;
}
