import { create } from "zustand";
import type { User as FirebaseUser } from "firebase/auth";
import type { Rider } from "@goshats/types";

interface AuthState {
  user: FirebaseUser | null;
  riderProfile: Rider | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  authInitialized: boolean;
  error: string | null;
  /** Set while an account is being created: signed in, but not ready to enter. */
  signingUp: boolean;

  setUser: (user: FirebaseUser | null) => void;
  setRiderProfile: (profile: Rider | null) => void;
  setLoading: (loading: boolean) => void;
  setError: (error: string | null) => void;
  setAuthInitialized: (initialized: boolean) => void;
  setSigningUp: (signingUp: boolean) => void;
  clearAuth: () => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  riderProfile: null,
  isLoading: true,
  isAuthenticated: false,
  authInitialized: false,
  error: null,
  signingUp: false,

  setUser: (user) => set({ user, isAuthenticated: !!user }),
  setRiderProfile: (riderProfile) => set({ riderProfile }),
  setLoading: (isLoading) => set({ isLoading }),
  setError: (error) => set({ error }),
  setAuthInitialized: (authInitialized) => set({ authInitialized }),
  setSigningUp: (signingUp) => set({ signingUp }),
  // Keeps `error`: it explains to the next screen why they were signed out.
  clearAuth: () =>
    set({
      user: null,
      riderProfile: null,
      isAuthenticated: false,
    }),
}));
