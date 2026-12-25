import { useLocationStore } from "@/store/location-store";
import { watchLocation } from "@goshats/ui";
import { useEffect } from "react";

/** This phone's own location, for the map, while the app is open. */
export function useLocation() {
  const location = useLocationStore((s) => s.currentLocation);

  useEffect(() => {
    const { setCurrentLocation, setHasPermission } = useLocationStore.getState();
    return watchLocation(
      ({ coords }) => setCurrentLocation(coords.latitude, coords.longitude),
      setHasPermission,
      10,
    );
  }, []);

  return { location };
}
