// Firebase config
export { app, db, rtdb, auth, storage, functions } from "./config";

// Auth
export * from "./auth";

// Firestore services
export * from "./firestore";

// Callable functions
export {
  requestWithdrawal,
  savePayoutDetail,
  getMyReferrals,
  applyReferralCode,
  startCall,
  joinCall,
  endCall,
  registerCallDevice,
  type CallConnection,
  type ReferralSummary,
  type SavePayoutDetailInput,
  type WithdrawalResult,
} from "./callables";

// Error reporting (JS-only, ships over EAS Update)
export {
  reportError,
  configureErrorReporting,
  installGlobalErrorHandlers,
  type ErrorContext,
} from "./error-reporting";

// Storage
export {
  uploadProfilePhoto,
  uploadRiderDocument,
  uploadDisputePhoto,
  deletePhoto,
} from "./storage";

// Messaging
export {
  requestNotificationPermission,
  saveFcmToken,
  removeFcmToken,
  setupNotificationHandler,
  addNotificationResponseListener,
} from "./messaging";
