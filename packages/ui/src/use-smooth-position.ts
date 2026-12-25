import { useEffect, useRef, useState } from "react";
import { metresBetween, type LatLng } from "./live-route";

const GLIDE_MS = 1500;
const FRAME_MS = 50;
/** Further than this is a jump after lost signal, not a drive to animate. */
const MAX_GLIDE_M = 1000;

/** Glides to each new position instead of hopping there every few seconds. */
export function useSmoothPosition(target: LatLng): LatLng {
  const [shown, setShown] = useState(target);
  const shownRef = useRef(target);
  const { latitude, longitude } = target;

  useEffect(() => {
    const show = (p: LatLng) => {
      shownRef.current = p;
      setShown(p);
    };
    const from = shownRef.current;
    const to = { latitude, longitude };
    const distance = metresBetween(from, to);
    if (distance < 1 || distance > MAX_GLIDE_M) {
      show(to);
      return;
    }

    const startedAt = Date.now();
    const timer = setInterval(() => {
      const t = Math.min(1, (Date.now() - startedAt) / GLIDE_MS);
      show({
        latitude: from.latitude + (to.latitude - from.latitude) * t,
        longitude: from.longitude + (to.longitude - from.longitude) * t,
      });
      if (t === 1) clearInterval(timer);
    }, FRAME_MS);
    return () => clearInterval(timer);
  }, [latitude, longitude]);

  return shown;
}
