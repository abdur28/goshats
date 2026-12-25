import { create } from "zustand";

interface LocationState {
  currentLocation: { latitude: number; longitude: number } | null;
  currentAddress: string | null;
  hasPermission: boolean;
  isWatching: boolean;
  /** When the server last heard from this phone; null before the first time. */
  lastReportedAt: number | null;
  /** Online, but the phone's location is off or not allowed. */
  locationBlocked: boolean;

  setCurrentLocation: (latitude: number, longitude: number) => void;
  setCurrentAddress: (address: string | null) => void;
  setHasPermission: (status: boolean) => void;
  setIsWatching: (watching: boolean) => void;
  setLastReportedAt: (at: number | null) => void;
  setLocationBlocked: (blocked: boolean) => void;
}

export const useLocationStore = create<LocationState>((set) => ({
  currentLocation: null,
  currentAddress: null,
  hasPermission: false,
  isWatching: false,
  lastReportedAt: null,
  locationBlocked: false,

  setCurrentLocation: (latitude, longitude) =>
    set({ currentLocation: { latitude, longitude } }),
  setCurrentAddress: (currentAddress) => set({ currentAddress }),
  setHasPermission: (hasPermission) => set({ hasPermission }),
  setIsWatching: (isWatching) => set({ isWatching }),
  setLastReportedAt: (lastReportedAt) => set({ lastReportedAt }),
  setLocationBlocked: (locationBlocked) => set({ locationBlocked }),
}));
