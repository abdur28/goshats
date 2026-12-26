import TrackingMapView from "@/components/map/TrackingMapView";
import OrderStatusTimeline from "@/components/tracking/OrderStatusTimeline";
import { COLORS } from "@/constants/theme";
import { useOrder } from "@/hooks/use-order";
import { useRider } from "@/hooks/use-rider";
import { formatNaira } from "@/lib/format";
import { useAuthStore } from "@/store/auth-store";
import { useBookingStore } from "@/store/booking-store";
import { useOrderStore } from "@/store/order-store";
import {
  cancelOrder,
  getPaymentMethods,
  getStops,
  updateOrderPaymentMethod,
} from "@goshats/firebase";
import type { PaymentMethod } from "@goshats/types";
import { callPerson } from "@goshats/calls";
import { Avatar } from "@goshats/ui";
import { router, useLocalSearchParams } from "expo-router";
import { ArrowLeft, Call, Message, Star1 } from "iconsax-react-native";
import React, { useState, useEffect } from "react";
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

const ACTIVE_STATUSES = new Set([
  "pending",
  "accepted",
  "arrived_pickup",
  "picked_up",
  "in_transit",
]);

const STATUS_LABELS: Record<string, string> = {
  pending: "Waiting for rider",
  accepted: "Rider en route",
  arrived_pickup: "Rider at pickup",
  picked_up: "Package picked up",
  in_transit: "On the way",
  delivered: "Delivered",
  cancelled: "Cancelled",
};

export default function TrackingScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { order, isLoading } = useOrder(id ?? null);
  const rider = useRider(order?.riderId);
  const [cancelling, setCancelling] = useState(false);
  const [rebooking, setRebooking] = useState(false);
  const { clearActiveOrder } = useOrderStore();
  const { user } = useAuthStore();

  // ─── Failed charge recovery ───────────────────────────────────────────────
  // The card is charged when a rider accepts, not at booking. If it declines,
  // the order sits at paymentStatus "failed" and the rider is told to hold —
  // the customer resolves it here.
  const paymentFailed = order?.paymentStatus === "failed";
  const [savedCards, setSavedCards] = useState<PaymentMethod[]>([]);
  const [fixingPayment, setFixingPayment] = useState(false);

  useEffect(() => {
    if (!user || !paymentFailed) return;
    getPaymentMethods(user.uid)
      .then(setSavedCards)
      .catch(() => setSavedCards([]));
  }, [user, paymentFailed]);

  const applyPaymentFix = async (
    method: "cash" | "card",
    methodId: string | null,
  ) => {
    if (!order) return;
    setFixingPayment(true);
    try {
      await updateOrderPaymentMethod(order.id, method, methodId);
      Alert.alert(
        method === "cash" ? "Switched to cash" : "Retrying payment",
        method === "cash"
          ? "Pay the rider in cash on delivery."
          : "We're charging your card now.",
      );
    } catch {
      Alert.alert("Error", "Could not update payment method. Try again.");
    } finally {
      setFixingPayment(false);
    }
  };

  const handleFixPayment = () => {
    const otherCards = savedCards.filter((c) => c.id !== order?.paymentMethodId);

    Alert.alert(
      "Payment failed",
      order?.paymentFailureReason
        ? `${order.paymentFailureReason}\n\nHow would you like to continue?`
        : "How would you like to continue?",
      [
        ...otherCards.slice(0, 2).map((c) => ({
          text: `Use card ••••${c.last4}`,
          onPress: () => applyPaymentFix("card", c.id),
        })),
        {
          text: "Pay with cash",
          onPress: () => applyPaymentFix("cash", null),
        },
        { text: "Not now", style: "cancel" as const },
      ],
    );
  };

  const isActive = ACTIVE_STATUSES.has(order?.status ?? "");
  const isDelivered = order?.status === "delivered";
  const alreadyRated = !!order?.customerRatingId;

  const handleDone = () => {
    clearActiveOrder();
    router.replace("/(tabs)" as any);
  };

  if (isLoading) {
    return (
      <SafeAreaView
        style={{
          flex: 1,
          backgroundColor: "#F9FAFB",
          alignItems: "center",
          justifyContent: "center",
        }}
        edges={["top"]}
      >
        <ActivityIndicator color={COLORS.primary} />
      </SafeAreaView>
    );
  }

  const notFoundScreen = (
    <SafeAreaView style={{ flex: 1, backgroundColor: "#F9FAFB" }} edges={["top"]}>
      <Pressable
        onPress={() => router.back()}
        style={{
          margin: 20, width: 40, height: 40, borderRadius: 20,
          backgroundColor: "#fff", alignItems: "center", justifyContent: "center",
          borderWidth: 1, borderColor: "#F3F4F6",
        }}
      >
        <ArrowLeft size={20} color="#111827" />
      </Pressable>
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
        <Text style={{ fontFamily: "PolySans-Neutral", color: "#6B7280" }}>
          Order not found.
        </Text>
      </View>
    </SafeAreaView>
  );

  if (!order) return notFoundScreen;

  // Prevent users from viewing orders that don't belong to them
  if (user && order.customerId !== user.uid) return notFoundScreen;

  // The rider may still be on the way to the pickup, but has no package yet.
  const canCancel = order.status === "pending" || order.status === "accepted";

  /** Same delivery, another rider: only the rider has to be chosen again. */
  const handleBookAgain = async () => {
    setRebooking(true);
    try {
      const stops = order.isMultiStop ? await getStops(order.id) : [];
      const booking = useBookingStore.getState();
      booking.resetBooking();
      booking.setPickup(order.pickup);
      booking.setDropoff(order.dropoff);
      stops.forEach(({ address, location, contactName, contactPhone, notes }) =>
        booking.addStop({ address, location, contactName, contactPhone, notes }),
      );
      booking.setLoadDetails(
        order.loadType,
        order.loadDescription,
        order.isHighValue,
        order.declaredValueKobo,
      );
      router.replace("/(booking)/riders" as any);
    } catch {
      Alert.alert("Couldn't open it", "Check your internet and try again.");
    } finally {
      setRebooking(false);
    }
  };

  const handleCancel = () => {
    Alert.alert("Cancel Order", order.status === "accepted"
      ? "Your rider is already on the way. Are you sure you want to cancel? Card payments are refunded."
      : "Are you sure you want to cancel this order?", [
      { text: "No", style: "cancel" },
      {
        text: "Yes, Cancel",
        style: "destructive",
        onPress: async () => {
          setCancelling(true);
          try {
            await cancelOrder(order.id, "Cancelled by customer");
            router.back();
          } catch {
            Alert.alert(
              "Couldn't cancel",
              "Your rider may already have the package. Check your internet and try again.",
            );
          } finally {
            setCancelling(false);
          }
        },
      },
    ]);
  };

  return (
    <View style={{ flex: 1, backgroundColor: "#F9FAFB" }}>
      {/* Map — 55% */}
      <View style={{ height: "55%" }}>
        <TrackingMapView
          orderId={id ?? null}
          destination={order.dropoff.location}
          pickup={order.pickup.location}
          status={order.status}
          riderLocation={rider?.currentLocation ?? undefined}
        />

        {/* Back button overlaid on map */}
        <SafeAreaView
          edges={["top"]}
          style={{ position: "absolute", top: 0, left: 0 }}
        >
          <Pressable
            onPress={() => router.back()}
            style={{
              margin: 16,
              width: 44,
              height: 44,
              borderRadius: 22,
              backgroundColor: "#fff",
              alignItems: "center",
              justifyContent: "center",
              shadowColor: "#000",
              shadowOffset: { width: 0, height: 2 },
              shadowOpacity: 0.1,
              shadowRadius: 6,
              elevation: 4,
            }}
          >
            <ArrowLeft size={20} color="#111827" />
          </Pressable>
        </SafeAreaView>
      </View>

      {/* Bottom content — 45% scrollable */}
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: 40 }}
        showsVerticalScrollIndicator={false}
      >
        {/* Delivered state */}
        {isDelivered && (
          <View style={{ padding: 20 }}>
            <View
              style={{
                backgroundColor: COLORS.primary,
                borderRadius: 24,
                padding: 20,
                alignItems: "center",
                marginBottom: 12,
              }}
            >
              <Text
                style={{
                  fontSize: 10,
                  fontFamily: "PolySans-Bulky",
                  color: "rgba(255,255,255,0.6)",
                  textTransform: "uppercase",
                  letterSpacing: 1.5,
                  marginBottom: 4,
                }}
              >
                Delivered
              </Text>
              <Text
                style={{
                  fontSize: 18,
                  fontFamily: "PolySans-Bulky",
                  color: "#FFFFFF",
                }}
              >
                Package delivered!
              </Text>
            </View>

            {!alreadyRated && (
              <Pressable
                onPress={() =>
                  router.push({
                    pathname: "/review/[id]",
                    params: { id: id ?? "" },
                  } as any)
                }
                style={{
                  backgroundColor: COLORS.accent,
                  borderRadius: 9999,
                  paddingVertical: 16,
                  alignItems: "center",
                  marginBottom: 12,
                }}
              >
                <Text
                  style={{
                    fontFamily: "PolySans-Bulky",
                    fontSize: 15,
                    color: "#fff",
                  }}
                >
                  Rate your delivery
                </Text>
              </Pressable>
            )}

            <Pressable
              onPress={handleDone}
              style={{ alignItems: "center", paddingVertical: 8 }}
            >
              <Text
                style={{
                  fontFamily: "PolySans-Neutral",
                  fontSize: 13,
                  color: "#9CA3AF",
                }}
              >
                {alreadyRated ? "Go to home" : "Skip for now"}
              </Text>
            </Pressable>
          </View>
        )}

        {/* Active order content */}
        {!isDelivered && (
          <View style={{ padding: 20 }}>
        {/* Status + address card */}
        <View
          style={{
            backgroundColor: "#1A1A1A",
            borderRadius: 24,
            padding: 18,
            marginBottom: 14,
          }}
        >
          <Text
            style={{
              fontSize: 10,
              fontFamily: "PolySans-Bulky",
              color: COLORS.accent,
              textTransform: "uppercase",
              letterSpacing: 1.5,
              marginBottom: 6,
            }}
          >
            {STATUS_LABELS[order.status] ?? order.status.replace(/_/g, " ")}
          </Text>
          <Text
            style={{
              fontSize: 16,
              fontFamily: "PolySans-Bulky",
              color: "#FFFFFF",
              marginBottom: 6,
            }}
            numberOfLines={2}
          >
            {order.dropoff.address}
          </Text>
          <Text
            style={{
              fontSize: 12,
              fontFamily: "PolySans-Neutral",
              color: "rgba(255,255,255,0.45)",
            }}
          >
            {formatNaira(order.totalAmountKobo)} ·{" "}
            {order.estimatedDurationSeconds
              ? `${Math.round(order.estimatedDurationSeconds / 60)} min`
              : "—"}{" "}
            ·{" "}
            {order.paymentMethod === "cash"
              ? "Cash on delivery"
              : order.paymentStatus === "paid"
                ? "Paid by card"
                : order.paymentStatus === "failed"
                  ? "Card declined"
                  : "Card charged when a rider accepts"}
          </Text>
        </View>

        {/* Failed charge — the rider has been told to hold, so make the fix
            impossible to miss rather than relying on the push notification. */}
        {paymentFailed && (
          <View
            style={{
              backgroundColor: "#FEF2F2",
              borderRadius: 20,
              padding: 16,
              marginBottom: 20,
              borderWidth: 1,
              borderColor: "#FECACA",
            }}
          >
            <Text
              style={{
                fontFamily: "PolySans-Median",
                fontSize: 15,
                color: "#991B1B",
                marginBottom: 4,
              }}
            >
              Payment failed
            </Text>
            <Text
              style={{
                fontFamily: "PolySans-Neutral",
                fontSize: 13,
                color: "#B91C1C",
                marginBottom: 12,
              }}
            >
              {order.paymentFailureReason ||
                "We couldn't charge your card."}{" "}
              Your rider is waiting — choose another card or pay with cash.
            </Text>
            <Pressable
              onPress={handleFixPayment}
              disabled={fixingPayment}
              style={{
                backgroundColor: "#DC2626",
                borderRadius: 999,
                paddingVertical: 12,
                alignItems: "center",
                opacity: fixingPayment ? 0.6 : 1,
              }}
            >
              {fixingPayment ? (
                <ActivityIndicator color="#FFFFFF" />
              ) : (
                <Text
                  style={{
                    fontFamily: "PolySans-Median",
                    fontSize: 14,
                    color: "#FFFFFF",
                  }}
                >
                  Fix payment
                </Text>
              )}
            </Pressable>
          </View>
        )}

        {/* Rider card */}
        {rider && (
          <View
            style={{
              backgroundColor: "#FFFFFF",
              borderRadius: 24,
              padding: 16,
              marginBottom: 20,
              borderWidth: 1,
              borderColor: "#F3F4F6",
              flexDirection: "row",
              alignItems: "center",
              gap: 12,
            }}
          >
            <Avatar
              uri={rider.profilePhotoUrl ?? undefined}
              name={`${rider.otherName} ${rider.surname}`}
              size="md"
            />
            <View style={{ flex: 1 }}>
              <Text
                style={{
                  fontSize: 15,
                  fontFamily: "PolySans-Bulky",
                  color: "#111827",
                }}
              >
                {rider.otherName} {rider.surname}
              </Text>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  marginTop: 3,
                }}
              >
                <Star1 size={11} color="#F59E0B" variant="Bold" />
                <Text
                  style={{
                    fontSize: 12,
                    fontFamily: "PolySans-Median",
                    color: "#6B7280",
                  }}
                >
                  {rider.averageRating?.toFixed(1) ?? "—"} ·{" "}
                  {rider.vehicleModel ?? ""} {rider.vehiclePlate ?? ""}
                </Text>
              </View>
            </View>
            <View style={{ flexDirection: "row", gap: 10 }}>
              {isActive && (
                <Pressable
                  onPress={() =>
                    router.push({
                      pathname: "/(tracking)/chat",
                      params: { orderId: id ?? "" },
                    } as any)
                  }
                  style={{
                    width: 44,
                    height: 44,
                    borderRadius: 22,
                    backgroundColor: COLORS.primary + "15",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Message size={20} color={COLORS.primary} variant="Bold" />
                </Pressable>
              )}
              {isActive && (
                <Pressable
                  onPress={() =>
                    callPerson({
                      orderId: id,
                      name: `${rider.otherName} ${rider.surname}`,
                      phone: order.contacts?.riderPhone ?? null,
                    })
                  }
                  style={{
                    width: 44,
                    height: 44,
                    borderRadius: 22,
                    backgroundColor: "#F3F4F6",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Call size={20} color="#374151" variant="Bold" />
                </Pressable>
              )}
            </View>
          </View>
        )}

        {/* Status timeline */}
        <View
          style={{
            backgroundColor: "#FFFFFF",
            borderRadius: 24,
            padding: 16,
            marginBottom: 14,
            borderWidth: 1,
            borderColor: "#F3F4F6",
          }}
        >
          <Text
            style={{
              fontSize: 12,
              fontFamily: "PolySans-Bulky",
              color: "#9CA3AF",
              textTransform: "uppercase",
              letterSpacing: 1,
              marginBottom: 16,
            }}
          >
            Delivery Progress
          </Text>
          <OrderStatusTimeline
            currentStatus={order.status}
            timeline={order.timeline}
          />
        </View>

        {order.status === "cancelled" && (
          <Pressable
            onPress={handleBookAgain}
            disabled={rebooking}
            accessibilityRole="button"
            style={{
              marginTop: 14,
              backgroundColor: COLORS.primary,
              borderRadius: 9999,
              paddingVertical: 16,
              alignItems: "center",
            }}
          >
            {rebooking ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <Text
                style={{
                  fontFamily: "PolySans-Bulky",
                  fontSize: 15,
                  color: "#fff",
                }}
              >
                Choose another rider
              </Text>
            )}
          </Pressable>
        )}

        {canCancel && (
          <Pressable
            onPress={handleCancel}
            disabled={cancelling}
            style={{
              borderRadius: 9999,
              paddingVertical: 14,
              borderWidth: 1.5,
              borderColor: "#EF4444",
              alignItems: "center",
              marginTop: 4,
              marginBottom: Platform.OS === "ios" ? 0 : 30,
            }}
          >
            {cancelling ? (
              <ActivityIndicator color="#EF4444" />
            ) : (
              <Text
                style={{
                  fontSize: 14,
                  fontFamily: "PolySans-Bulky",
                  color: "#EF4444",
                }}
              >
                Cancel Order
              </Text>
            )}
          </Pressable>
        )}
          </View>
        )}
      </ScrollView>
    </View>
  );
}
