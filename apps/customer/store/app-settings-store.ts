import { create } from "zustand";
import type { AppSettings } from "@goshats/types";

/**
 * Mirrors settings/app. Null until the document loads, and callers must treat
 * that as "unknown" and fail open rather than as "maintenance is off".
 */
interface AppSettingsState {
  settings: AppSettings | null;
  isLoaded: boolean;
  setSettings: (settings: AppSettings | null) => void;
}

export const useAppSettingsStore = create<AppSettingsState>((set) => ({
  settings: null,
  isLoaded: false,
  setSettings: (settings) => set({ settings, isLoaded: settings !== null }),
}));
