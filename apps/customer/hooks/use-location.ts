import { useLocationStore } from "@/store/location-store";
import { watchLocation } from "@goshats/ui";
import * as Location from "expo-location";
import { useEffect } from "react";

async function describePlace(latitude: number, longitude: number) {
  const [place] = await Location.reverseGeocodeAsync({ latitude, longitude });
  if (!place) return null;
  return [place.name, place.district || place.subregion, place.city]
    .filter(Boolean)
    .join(", ");
}

/** The customer's own location while the app is open. */
export function useLocation() {
  const location = useLocationStore((s) => s.currentLocation);
  const address = useLocationStore((s) => s.currentAddress);
  const heading = useLocationStore((s) => s.heading);
  const hasPermission = useLocationStore((s) => s.hasPermission);

  useEffect(() => {
    const store = useLocationStore.getState();
    let described = false;

    return watchLocation(
      ({ coords }) => {
        const { latitude, longitude, heading: direction } = coords;
        store.setCurrentLocation(latitude, longitude);
        // Negative means unknown.
        if (direction != null && direction >= 0) store.setHeading(direction);

        if (described) return;
        described = true;
        describePlace(latitude, longitude)
          .then((text) => text && store.setCurrentAddress(text))
          .catch(() => {
            described = false; // no connection yet; try with the next location
          });
      },
      store.setHasPermission,
      20,
    );
  }, []);

  return { location, address, heading, hasPermission };
}
