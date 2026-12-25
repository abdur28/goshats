import { cssInterop } from "nativewind";
import React from "react";
import type { ViewProps } from "react-native";
import { KeyboardAvoidingView as KCKeyboardAvoidingView } from "react-native-keyboard-controller";

// NativeWind only maps className -> style for components it knows about. This
// one comes from a third-party package, so without registering it every
// `className` on the 21 call sites would be dropped and the layouts (flex-1,
// bg-white) would silently collapse.
cssInterop(KCKeyboardAvoidingView, { className: "style" });

interface KeyboardAvoidingViewProps extends ViewProps {
  children: React.ReactNode;
  className?: string;
  keyboardVerticalOffset?: number;
  /** Set inside a page-sheet Modal, which does not start at the top of the screen. */
  automaticOffset?: boolean;
}

/**
 * Keyboard avoidance that works under Android edge-to-edge.
 *
 * Edge-to-edge is always on from Expo SDK 54, and a window laid out behind the
 * system bars does not resize when the IME opens — `adjustResize` in the
 * manifest no longer reaches the JS layout, it arrives as a window inset. The
 * platform `KeyboardAvoidingView` never learns about that inset, so on Android
 * the keyboard covers the content and a ScrollView still believes it has the
 * full screen, leaving nothing to scroll.
 *
 * Two JS-only attempts at reading the height ourselves both failed in the
 * field: Reanimated's `useAnimatedKeyboard` takes over the window's inset
 * handling and misreports on Android (software-mansion/react-native-reanimated
 * #5811, #6727), and RN's own `Keyboard` events report a height far short of
 * the real IME inset here — enough padding to produce a few pixels of scroll
 * that springs straight back.
 *
 * react-native-keyboard-controller reads the real IME WindowInset natively, so
 * `behavior="padding"` is correct on both platforms and the two stay in sync.
 * Requires `<KeyboardProvider>` at the app root and a native build — it is a
 * native module, so it cannot ship over `eas update`.
 */
export function KeyboardAvoidingView({
  children,
  className = "",
  keyboardVerticalOffset = 0,
  style,
  ...props
}: KeyboardAvoidingViewProps) {
  return (
    <KCKeyboardAvoidingView
      className={className}
      behavior="padding"
      keyboardVerticalOffset={keyboardVerticalOffset}
      style={style}
      {...props}
    >
      {children}
    </KCKeyboardAvoidingView>
  );
}
