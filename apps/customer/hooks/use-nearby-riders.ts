import { useLocationStore } from "@/store/location-store";
import { getNearbyRiders } from "@goshats/firebase";
import type { RiderProfile } from "@goshats/types";
import { useFocusEffect } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { AppState } from "react-native";

const REFRESH_MS = 30_000;

/**
 * Bookable riders around `around`, or around the customer when left out. Stays
 * up to date while the screen is open: riders move, get booked and go offline.
 */
export function useNearbyRiders(
  radiusKm: number = 10,
  around?: { latitude: number; longitude: number } | null,
) {
  const currentLocation = useLocationStore((s) => s.currentLocation);
  const viewLocation = useLocationStore((s) => s.viewLocation);
  const origin = around ?? viewLocation ?? currentLocation;

  // About 100 m. Walking around the house is no reason to search again.
  const latitude = origin ? Number(origin.latitude.toFixed(3)) : null;
  const longitude = origin ? Number(origin.longitude.toFixed(3)) : null;

  const [riders, setRiders] = useState<RiderProfile[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);

  const search = useCallback(
    async (quietly: boolean) => {
      if (latitude == null || longitude == null) return;
      const mine = ++latest.current;
      if (!quietly) {
        setIsLoading(true);
        setError(null);
      }
      try {
        const found = await getNearbyRiders(latitude, longitude, radiusKm);
        if (mine !== latest.current) return; // a newer search has started
        setRiders(found);
        setHasLoaded(true);
        setError(null);
      } catch (err: any) {
        // A failed background refresh keeps what is on screen.
        if (mine === latest.current && !quietly) {
          setError(err.message || "Failed to fetch nearby riders");
        }
      } finally {
        if (mine === latest.current) setIsLoading(false);
      }
    },
    [latitude, longitude, radiusKm],
  );

  useFocusEffect(
    useCallback(() => {
      void search(false);
      const refresh = () => {
        if (AppState.currentState === "active") void search(true);
      };
      const timer = setInterval(refresh, REFRESH_MS);
      const subscription = AppState.addEventListener("change", refresh);
      return () => {
        clearInterval(timer);
        subscription.remove();
      };
    }, [search]),
  );

  const refetch = useCallback(() => search(false), [search]);
  return { riders, isLoading, error, refetch };
}
