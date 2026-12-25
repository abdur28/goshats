import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

const SETTLE_MS = 1500;

/**
 * A `key` for a bottom sheet that must always be visible.
 *
 * On Android, if a system pop-up (location, permissions) covers the app while
 * the sheet is mounting, the update that draws it is lost. The sheet then
 * believes it is open at the right position, so nothing ever draws it again.
 * Until it has had an uninterrupted moment on screen, mount it afresh each time
 * the app comes back to the front.
 */
export function useSheetKey(): number {
  const [key, setKey] = useState(0);
  const settled = useRef(false);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const startSettling = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        settled.current = AppState.currentState === "active";
      }, SETTLE_MS);
    };
    if (AppState.currentState === "active") startSettling();

    const subscription = AppState.addEventListener("change", (state) => {
      clearTimeout(timer);
      if (settled.current || state !== "active") return;
      setKey((k) => k + 1);
      startSettling();
    });
    return () => {
      clearTimeout(timer);
      subscription.remove();
    };
  }, []);

  return key;
}
