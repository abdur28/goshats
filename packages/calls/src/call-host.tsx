import { Ionicons } from "@expo/vector-icons";
import { useEffect, useState } from "react";
import { Modal, Pressable, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  hangUp,
  setMinimised,
  startListeningForCalls,
  toggleMute,
  toggleSpeaker,
  useCallState,
  type CallState,
} from "./manager";

const PHASE_TEXT = {
  idle: "",
  calling: "Calling…",
  connecting: "Connecting…",
  connected: "",
  reconnecting: "Weak network, reconnecting…",
} as const;

function useStatusText({ phase, connectedAt }: CallState) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!connectedAt) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [connectedAt]);

  if (phase !== "connected" || !connectedAt) return PHASE_TEXT[phase];
  const seconds = Math.max(0, Math.floor((now - connectedAt) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function RoundButton(props: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: () => void;
  on?: boolean;
  danger?: boolean;
}) {
  const { icon, label, onPress, on, danger } = props;
  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: !!on }}
      onPress={onPress}
      activeOpacity={0.7}
      style={styles.action}
    >
      <View style={[styles.round, on && styles.roundOn, danger && styles.roundDanger]}>
        <Ionicons
          name={icon}
          size={28}
          color={on ? "#111827" : "#FFFFFF"}
          style={danger && styles.hangUpIcon}
        />
      </View>
      <Text style={styles.actionLabel}>{label}</Text>
    </TouchableOpacity>
  );
}

/** Mount once inside the signed-in part of an app. */
export function CallHost() {
  const insets = useSafeAreaInsets();
  const call = useCallState();
  const status = useStatusText(call);

  useEffect(startListeningForCalls, []);

  if (call.phase === "idle") return null;

  if (call.minimised) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Return to call with ${call.name}`}
        onPress={() => setMinimised(false)}
        style={[styles.bar, { top: insets.top + 6 }]}
      >
        <Ionicons name="call" size={16} color="#FFFFFF" />
        <Text style={styles.barText} numberOfLines={1}>
          {call.name} · {status}
        </Text>
        <Text style={styles.barHint}>Return</Text>
      </Pressable>
    );
  }

  return (
    <Modal
      visible
      animationType="fade"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={() => setMinimised(true)}
    >
      <View
        style={[
          styles.screen,
          { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 40 },
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Minimise call"
          hitSlop={12}
          onPress={() => setMinimised(true)}
          style={styles.minimise}
        >
          <Ionicons name="chevron-down" size={28} color="#FFFFFF" />
        </Pressable>

        <View style={styles.person}>
          <View style={styles.avatar}>
            <Text style={styles.initial}>{call.name.trim().charAt(0).toUpperCase()}</Text>
          </View>
          <Text style={styles.name} numberOfLines={2}>
            {call.name}
          </Text>
          <Text style={styles.status} accessibilityLiveRegion="polite">
            {status}
          </Text>
        </View>

        <View style={styles.actions}>
          <RoundButton
            icon={call.muted ? "mic-off" : "mic"}
            label={call.muted ? "Unmute" : "Mute"}
            on={call.muted}
            onPress={toggleMute}
          />
          <RoundButton icon="call" label="End" danger onPress={hangUp} />
          <RoundButton
            icon="volume-high"
            label="Speaker"
            on={call.speaker}
            onPress={toggleSpeaker}
          />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#0B3D2A", paddingHorizontal: 24 },
  minimise: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  person: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10 },
  avatar: {
    width: 112,
    height: 112,
    borderRadius: 56,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.14)",
    marginBottom: 12,
  },
  initial: { fontSize: 44, fontWeight: "700", color: "#FFFFFF" },
  name: { fontSize: 26, fontWeight: "700", color: "#FFFFFF", textAlign: "center" },
  status: { fontSize: 16, color: "rgba(255,255,255,0.8)", fontVariant: ["tabular-nums"] },
  actions: { flexDirection: "row", justifyContent: "space-around" },
  action: { alignItems: "center", gap: 8, minWidth: 80 },
  round: {
    width: 68,
    height: 68,
    borderRadius: 34,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.16)",
  },
  roundOn: { backgroundColor: "#FFFFFF" },
  roundDanger: { backgroundColor: "#DC2626" },
  hangUpIcon: { transform: [{ rotate: "135deg" }] },
  actionLabel: { fontSize: 13, color: "#FFFFFF" },
  bar: {
    position: "absolute",
    left: 16,
    right: 16,
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    borderRadius: 22,
    backgroundColor: "#006B3F",
    elevation: 8,
    zIndex: 100,
  },
  barText: { flex: 1, fontSize: 14, fontWeight: "600", color: "#FFFFFF" },
  barHint: { fontSize: 13, color: "rgba(255,255,255,0.85)" },
});
