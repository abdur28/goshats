import { create } from "zustand";
import type { PricingSettings } from "@goshats/types";

/**
 * Deliberately has no default settings. Fares are authored in settings/pricing
 * and recomputed server-side from that same document, so a local fallback can
 * only ever quote a price the server will refuse to charge. Until the document
 * loads, `settings` is null and callers must not offer a price.
 */
interface PricingState {
  settings: PricingSettings | null;
  isLoaded: boolean;
  setSettings: (settings: PricingSettings | null) => void;
}

export const usePricingStore = create<PricingState>((set) => ({
  settings: null,
  isLoaded: false,
  setSettings: (settings) => set({ settings, isLoaded: settings !== null }),
}));
