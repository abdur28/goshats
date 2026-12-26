import { COLORS } from "@/constants/theme";
import { BottomSheetScrollView } from "@gorhom/bottom-sheet";
import { useVisibilityProblem } from "@/hooks/use-visibility-problem";
import type { ConditionAtPickup, Order, OrderStatus, OrderStop, Rider } from "@goshats/types";
import { Radar, WifiSquare } from "iconsax-react-native";
import { useEffect } from "react";
import { Platform, Pressable, Switch, Text, View } from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { ActiveDeliveryCard } from "./ActiveDeliveryCard";
import { DeliveryCompleteCard } from "./DeliveryCompleteCard";
import { RequestCard } from "./RequestCard";

export type DashboardMode = "offline" | "online" | "requests" | "delivery" | "complete";

interface RiderBottomSheetContentProps {
  mode: DashboardMode;
  isOnline: boolean;
  onToggle: (value: boolean) => void;
  offlineReason?: Rider["offlineReason"];
  onFixLocation: () => void;
  requests: Order[];
  onAccept: (id: string) => void;
  onReject: (id: string) => void;
  onRequestPress: (order: Order) => void;
  activeOrder: Order | null;
  stops: OrderStop[];
  onStatusUpdate: (status: OrderStatus) => void;
  onConditionConfirm: (condition: ConditionAtPickup) => void;
  onChat: () => void;
  onCancelDelivery: () => void;
  onDeliveryDone: () => void;
  completedEarningsKobo?: number;
}

function AnimatedDot({ delay, color }: { delay: number; color: string }) {
  const opacity = useSharedValue(0.3);

  useEffect(() => {
    opacity.value = withDelay(
      delay,
      withRepeat(
        withSequence(
          withTiming(1, { duration: 350 }),
          withTiming(0.3, { duration: 350 }),
        ),
        -1,
        false,
      ),
    );
  }, []);

  const style = useAnimatedStyle(() => ({ opacity: opacity.value }));

  return (
    <Animated.View
      style={[
        { width: 4, height: 4, borderRadius: 2, backgroundColor: color },
        style,
      ]}
    />
  );
}

function AnimatedDots({ color }: { color: string }) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 3,
        marginLeft: 3,
      }}
    >
      <AnimatedDot delay={0} color={color} />
      <AnimatedDot delay={200} color={color} />
      <AnimatedDot delay={400} color={color} />
    </View>
  );
}

export function RiderBottomSheetContent({
  mode,
  isOnline,
  onToggle,
  offlineReason,
  onFixLocation,
  requests,
  onAccept,
  onReject,
  onRequestPress,
  activeOrder,
  stops,
  onStatusUpdate,
  onConditionConfirm,
  onChat,
  onCancelDelivery,
  onDeliveryDone,
  completedEarningsKobo,
}: RiderBottomSheetContentProps) {
  const problem = useVisibilityProblem(isOnline || mode === "delivery");
  const statusLine = !isOnline
    ? offlineReason === "missed_request"
      ? "You missed a request. Go online when you're ready"
      : offlineReason === "unreachable"
        ? "We lost contact with your phone. Go online again"
        : "Toggle to start earning"
    : problem === "location"
      ? "Location is off. Tap to fix"
      : problem === "connection"
        ? "No connection. Customers can't see you"
        : "Receiving delivery requests";
  const dotColor = isOnline ? "rgba(255,255,255,0.7)" : "#9CA3AF";

  // Delivery complete
  if (mode === "complete") {
    return (
      <BottomSheetScrollView
        contentContainerStyle={{ paddingTop: 8, paddingBottom: 140, paddingHorizontal: 20 }}
        showsVerticalScrollIndicator={false}
      >
        <DeliveryCompleteCard
          earningsKobo={completedEarningsKobo ?? 0}
          onDone={onDeliveryDone}
        />
      </BottomSheetScrollView>
    );
  }

  // Active delivery
  if (mode === "delivery" && activeOrder) {
    return (
      <BottomSheetScrollView
        contentContainerStyle={{ paddingTop: 8, paddingBottom: 140, paddingHorizontal: 20 }}
        showsVerticalScrollIndicator={false}
      >
        {problem && (
          <Pressable
            onPress={problem === "location" ? onFixLocation : undefined}
            className="mb-3 rounded-2xl bg-amber-50 px-4 py-3"
          >
            <Text className="font-sans text-[13px] text-amber-800">
              {problem === "location"
                ? "Your location is off, so your customer can't follow you. Tap to fix."
                : "No connection. Your customer can't see where you are until it's back."}
            </Text>
          </Pressable>
        )}
        <ActiveDeliveryCard
          order={activeOrder}
          stops={stops}
          onStatusUpdate={onStatusUpdate}
          onConditionConfirm={onConditionConfirm}
          onChat={onChat}
          onCancel={onCancelDelivery}
        />
      </BottomSheetScrollView>
    );
  }

  // Idle / requests mode — show toggle + optional cards
  return (
    <BottomSheetScrollView
      contentContainerStyle={{ paddingTop: 8, paddingBottom: 140, paddingHorizontal: 20 }}
      showsVerticalScrollIndicator={false}
    >
      {/* Toggle pill */}
      <View
        className={`flex-row items-center rounded-full py-2.5 pl-2.5 pr-5 gap-3 ${isOnline ? "bg-primary" : "bg-gray-100"}`}
        style={{
          shadowColor: isOnline ? COLORS.primary : "#000",
          shadowOffset: { width: 0, height: 4 },
          shadowOpacity: isOnline ? 0.25 : 0.06,
          shadowRadius: 12,
          elevation: 4,
        }}
      >
        <View
          className="w-[52px] h-[52px] rounded-full items-center justify-center"
          style={{ backgroundColor: isOnline ? "rgba(255,255,255,0.2)" : "#fff" }}
        >
          {isOnline ? (
            <Radar size={24} color="#fff" variant="Bulk" />
          ) : (
            <WifiSquare size={24} color="#9CA3AF" variant="Bulk" />
          )}
        </View>

        <Pressable
          className="flex-1"
          disabled={problem !== "location"}
          onPress={onFixLocation}
        >
          <Text
            className={`font-sans-bold text-[15px] mb-0.5 ${isOnline ? "text-white" : "text-gray-900"}`}
          >
            {isOnline ? "You're Online" : "You're Offline"}
          </Text>
          <View className="flex-row items-center">
            <Text
              className="font-sans text-xs shrink"
              style={{ color: isOnline ? "rgba(255,255,255,0.7)" : "#9CA3AF" }}
            >
              {statusLine}
            </Text>
            {isOnline && !problem && <AnimatedDots color={dotColor} />}
          </View>
        </Pressable>

        <Switch
          value={isOnline}
          onValueChange={onToggle}
          trackColor={{ false: "#D1D5DB", true: "rgba(255,255,255,0.35)" }}
          thumbColor="#ffffff"
          className={Platform.OS === "ios" ? "mt-3" : ""}
          ios_backgroundColor="#D1D5DB"
        />
      </View>

      {/* Request cards */}
      {requests.length > 0 && (
        <View className="mt-4">
          {requests.map((order) => (
            <RequestCard
              key={order.id}
              order={order}
              onAccept={() => onAccept(order.id)}
              onReject={() => onReject(order.id)}
              onPress={() => onRequestPress(order)}
            />
          ))}
        </View>
      )}
    </BottomSheetScrollView>
  );
}
