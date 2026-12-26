import {
  RiderBottomSheetContent,
  type DashboardMode,
} from "@/components/dashboard/RiderBottomSheetContent";
import RoutePolyline from "@/components/map/RoutePolyline";
import UserLocationMarker from "@/components/map/UserLocationMarker";
import { COLORS } from "@/constants/theme";
import { useIncomingRequests } from "@/hooks/use-incoming-requests";
import { useLocation } from "@/hooks/use-location";
import { useNotifications } from "@/hooks/use-notifications";
import { useOrderStops } from "@/hooks/use-order-stops";
import { useRiderEarning } from "@/hooks/use-rider-earning";
import { getDirectionsWithCoordinates } from "@/lib/maps";
import { ensureLocationReady } from "@/lib/location-permission";
import { useAuthStore } from "@/store/auth-store";
import { useDeliveryStore } from "@/store/delivery-store";
import BottomSheet from "@gorhom/bottom-sheet";
import {
  acceptOrder,
  getOrder,
  cancelOrder,
  updateConditionAtPickup,
  updateOrderStatus,
} from "@goshats/firebase/src/firestore/orders";
import { setRiderOnline } from "@goshats/firebase/src/firestore/riders";
import type { ConditionAtPickup, Order, OrderStatus } from "@goshats/types";
import { Avatar, TAB_BAR_HEIGHT, tabBarBottom, useLiveRoute, useSheetKey } from "@goshats/ui";
import { router } from "expo-router";
import { Gps, Notification } from "iconsax-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Pressable, Text, useWindowDimensions, View } from "react-native";
import MapView, { PROVIDER_GOOGLE } from "react-native-maps";
import { ReduceMotion, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

const LAGOS_REGION = {
  latitude: 6.5244,
  longitude: 3.3792,
  latitudeDelta: 0.05,
  longitudeDelta: 0.02,
};

type RoutePoints = {
  pickup: { latitude: number; longitude: number };
  dropoff: { latitude: number; longitude: number };
} | null;

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

export default function DashboardScreen() {
  const insets = useSafeAreaInsets();
  const { user, riderProfile } = useAuthStore();
  const riderName =
    [riderProfile?.otherName, riderProfile?.surname].filter(Boolean).join(" ") || "Rider";
  const { activeOrder, clearDelivery } = useDeliveryStore();
  const { unreadCount } = useNotifications();
  const riderEarning = useRiderEarning();
  const bottomSheetRef = useRef<BottomSheet>(null);
  const mapRef = useRef<MapView>(null);

  // The collapsed sheet must always show the online toggle above the tab bar.
  // It used to be a percentage of the screen while the tab bar sits at a fixed
  // offset, so on short screens (or with a large display size) the tabs covered
  // the toggle and the rider could not go online.
  const { height: windowHeight, fontScale } = useWindowDimensions();
  const collapsedHeight =
    tabBarBottom(insets.bottom) +
    TAB_BAR_HEIGHT +
    32 + // drag handle and the content's top padding
    Math.max(52, 44 * fontScale) + 20 + // toggle card: icon or two text lines, plus padding
    16; // gap between the card and the tabs
  const snapPoints = useMemo(
    () => [
      collapsedHeight,
      Math.max(windowHeight * 0.6, collapsedHeight + 80),
      Math.max(windowHeight * 0.89, collapsedHeight + 160),
    ],
    [collapsedHeight, windowHeight],
  );

  // The sheet holds the online toggle, so it must never stay closed. If its
  // container is re-measured while it is opening (insets arriving late on some
  // Android phones), the library can settle on "closed" and nothing reopens it.
  const sheetIndex = useSharedValue(-1);
  useEffect(() => {
    const timer = setInterval(() => {
      if (sheetIndex.get() < 0) bottomSheetRef.current?.snapToIndex(0);
    }, 1000);
    return () => clearInterval(timer);
  }, [sheetIndex]);

  const sheetKey = useSheetKey();

  const [showRecenter, setShowRecenter] = useState(false);
  // The switch shows the rider's own choice. Losing the network for a while
  // hides them from customers (isOnline) but never flips this.
  const wantsOnline = !!(riderProfile?.wantsOnline ?? riderProfile?.isOnline);
  // What was just tapped, until the record catches up.
  const [tapped, setTapped] = useState<boolean | null>(null);
  const isOnline = tapped ?? wantsOnline;
  const [selectedRoute, setSelectedRoute] = useState<RoutePoints>(null);
  const [completedOrder, setCompletedOrder] = useState<Order | null>(null);
  const hasAnimatedRef = useRef(false);
  const prevRequestCount = useRef(0);
  const prevActiveOrderRef = useRef<Order | null>(null);
  const cancelledByMeRef = useRef<string | null>(null);

  const { location } = useLocation();
  const { requests, dismissRequest } = useIncomingRequests(isOnline);

  // Derive dashboard mode
  const mode: DashboardMode = completedOrder
    ? "complete"
    : activeOrder
      ? "delivery"
      : requests.length > 0
        ? "requests"
        : isOnline
          ? "online"
          : "offline";

  // Where the rider is heading now: the pickup, then the dropoff.
  const goingToPickup =
    activeOrder?.status === "accepted" || activeOrder?.status === "arrived_pickup";
  const stops = useOrderStops(activeOrder);
  const target =
    (goingToPickup
      ? activeOrder?.pickup
      : (stops.find((stop) => stop.status === "pending") ?? activeOrder?.dropoff)
    )?.location ?? null;
  const liveRoute = useLiveRoute(location, target, getDirectionsWithCoordinates);
  const deliveryRoute: RoutePoints =
    location && target ? { pickup: location, dropoff: target } : null;

  // The route to show on map: delivery route takes priority over preview
  const mapRoute = deliveryRoute ?? selectedRoute;

  // Animate map to user location on first fix
  if (location && !hasAnimatedRef.current && mapRef.current) {
    hasAnimatedRef.current = true;
    mapRef.current.animateToRegion(
      {
        latitude: location.latitude,
        longitude: location.longitude,
        latitudeDelta: 0.015,
        longitudeDelta: 0.008,
      },
      800,
    );
  }

  // Auto-expand bottom sheet when new requests arrive
  useEffect(() => {
    if (requests.length > prevRequestCount.current) {
      bottomSheetRef.current?.snapToIndex(1);
    }
    prevRequestCount.current = requests.length;
  }, [requests.length]);

  // Fit map to delivery route when it changes
  useEffect(() => {
    if (!deliveryRoute || !mapRef.current) return;
    mapRef.current.fitToCoordinates(
      [
        {
          latitude: deliveryRoute.pickup.latitude,
          longitude: deliveryRoute.pickup.longitude,
        },
        {
          latitude: deliveryRoute.dropoff.latitude,
          longitude: deliveryRoute.dropoff.longitude,
        },
      ],
      {
        edgePadding: { top: 120, right: 50, bottom: 280, left: 50 },
        animated: true,
      },
    );
    // Once per leg, and as soon as the first location is known; not at every
    // move, or the rider could never look around on the map.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeOrder?.id, goingToPickup, !!deliveryRoute]);

  // An order that stops being active was either delivered or cancelled, and only
  // the order itself says which.
  useEffect(() => {
    if (activeOrder) {
      prevActiveOrderRef.current = activeOrder;
      setCompletedOrder(null);
      return;
    }
    const ended = prevActiveOrderRef.current;
    prevActiveOrderRef.current = null;
    if (!ended) return;

    getOrder(ended.id)
      .then((order) => {
        // The next delivery may have started while this was loading.
        if (!order || prevActiveOrderRef.current) return;
        if (order.status === "delivered") {
          setCompletedOrder(order);
        } else if (order.status === "cancelled" && cancelledByMeRef.current !== order.id) {
          Alert.alert(
            "Delivery cancelled",
            "This delivery was cancelled. You don't need to continue with it.",
          );
        }
      })
      .catch(() => {});
  }, [activeOrder]);

  // ── Handlers ──

  const handleToggleOnline = async (value: boolean) => {
    if (!user?.uid) return;
    setTapped(value);
    if (!value) setSelectedRoute(null);
    try {
      if (value && !(await ensureLocationReady())) return;
      await setRiderOnline(user.uid, value, !!activeOrder);
    } catch {
      Alert.alert(
        value ? "Couldn't go online" : "Couldn't go offline",
        "Please check your connection and try again.",
      );
    } finally {
      setTapped(null);
    }
  };

  const handleRegionChange = useCallback(
    (region: { latitude: number; longitude: number }) => {
      if (!location) return;
      const drift =
        Math.abs(region.latitude - location.latitude) +
        Math.abs(region.longitude - location.longitude);
      setShowRecenter(drift > 0.003);
    },
    [location],
  );

  const handleRecenter = useCallback(() => {
    if (!location || !mapRef.current) return;
    mapRef.current.animateToRegion(
      {
        latitude: location.latitude,
        longitude: location.longitude,
        latitudeDelta: 0.015,
        longitudeDelta: 0.008,
      },
      600,
    );
    setShowRecenter(false);
  }, [location]);

  const handleRequestPress = useCallback((order: Order) => {
    if (!order.pickup?.location || !order.dropoff?.location) return;
    setSelectedRoute({
      pickup: order.pickup.location,
      dropoff: order.dropoff.location,
    });
    bottomSheetRef.current?.snapToIndex(0);
    mapRef.current?.fitToCoordinates(
      [
        {
          latitude: order.pickup.location.latitude,
          longitude: order.pickup.location.longitude,
        },
        {
          latitude: order.dropoff.location.latitude,
          longitude: order.dropoff.location.longitude,
        },
      ],
      {
        edgePadding: { top: 120, right: 50, bottom: 280, left: 50 },
        animated: true,
      },
    );
  }, []);

  const handleAccept = useCallback(
    async (id: string) => {
      if (!user?.uid) return;
      try {
        await acceptOrder(id, user.uid);
        dismissRequest(id);
        setSelectedRoute(null);
        bottomSheetRef.current?.snapToIndex(1);
      } catch {
        Alert.alert(
          "Couldn't accept",
          "This request may have been cancelled. Please check your connection and try again.",
        );
      }
    },
    [user?.uid, dismissRequest],
  );

  /**
   * Declining used to only drop the card from this rider's screen. Orders are
   * assigned to one rider — there is no pool another rider could pick it up
   * from — so the order stayed `pending` with this rider's id on it and the
   * customer waited on a rider who had already refused. Nothing recovered it
   * except cancelStaleOrders, which runs once a day at 09:00.
   *
   * Cancelling is the honest outcome: onOrderStatusChanged then tells the
   * customer, who can book someone else. Nothing has been charged at this
   * point — the card is only billed on accept — so there is no refund to make.
   */
  const handleReject = useCallback(
    (id: string) => {
      Alert.alert(
        "Decline this request?",
        "The customer's order will be cancelled so they can book another rider.",
        [
          { text: "Keep", style: "cancel" },
          {
            text: "Decline",
            style: "destructive",
            onPress: async () => {
              // Drop it from the list first — the rider has decided, and a
              // failed write must not leave a request they can't get rid of.
              dismissRequest(id);
              setSelectedRoute(null);
              try {
                await cancelOrder(id, "Rider declined the request");
              } catch {
                Alert.alert(
                  "Couldn't decline",
                  "We couldn't cancel that order. Please check your connection and try again.",
                );
              }
            },
          },
        ],
      );
    },
    [dismissRequest],
  );

  /** Before the pickup only: with the package in hand, it has to go somewhere. */
  const handleCancelDelivery = useCallback(() => {
    if (!activeOrder) return;
    const unpaid = activeOrder.paymentStatus === "failed";
    Alert.alert(
      "Cancel this delivery?",
      unpaid
        ? "The customer's payment hasn't gone through. Cancelling releases you from this job."
        : "The customer is waiting for you and will have to choose another rider. Only cancel if you really can't go.",
      [
        { text: "Keep it", style: "cancel" },
        {
          text: "Cancel delivery",
          style: "destructive",
          onPress: async () => {
            cancelledByMeRef.current = activeOrder.id;
            try {
              await cancelOrder(
                activeOrder.id,
                unpaid
                  ? "Rider cancelled — payment unresolved"
                  : "The rider could not make it",
              );
            } catch {
              cancelledByMeRef.current = null;
              Alert.alert(
                "Couldn't cancel",
                "Please check your connection and try again.",
              );
            }
          },
        },
      ],
    );
  }, [activeOrder]);

  const handleStatusUpdate = useCallback(
    async (nextStatus: OrderStatus) => {
      if (!activeOrder) return;
      try {
        await updateOrderStatus(activeOrder.id, nextStatus);
      } catch {
        Alert.alert(
          "Couldn't update the delivery",
          "Please check your connection and try again.",
        );
      }
    },
    [activeOrder],
  );

  const handleConditionConfirm = useCallback(
    async (condition: ConditionAtPickup) => {
      if (!activeOrder) return;
      const { id } = activeOrder;

      if (condition === "refused") {
        // No package, no delivery: cancelling also refunds a card payment.
        Alert.alert(
          "Sender refused?",
          "This cancels the delivery. The customer gets their money back if they paid by card.",
          [
            { text: "Go back", style: "cancel" },
            {
              text: "Cancel delivery",
              style: "destructive",
              onPress: async () => {
                cancelledByMeRef.current = id;
                try {
                  await updateConditionAtPickup(id, condition);
                  await cancelOrder(id, "The sender did not hand over the package");
                } catch {
                  cancelledByMeRef.current = null;
                  Alert.alert(
                    "Couldn't cancel",
                    "Please check your connection and try again.",
                  );
                }
              },
            },
          ],
        );
        return;
      }

      try {
        await updateConditionAtPickup(id, condition);
        await updateOrderStatus(id, "picked_up");
      } catch {
        Alert.alert(
          "Couldn't update the delivery",
          "Please check your connection and try again.",
        );
      }
    },
    [activeOrder],
  );

  const handleDeliveryDone = useCallback(() => {
    setCompletedOrder(null);
    clearDelivery();
    setSelectedRoute(null);
  }, [clearDelivery]);

  return (
    <View style={{ flex: 1 }}>
      {/* Full-screen Map */}
      <MapView
        ref={mapRef}
        provider={PROVIDER_GOOGLE}
        style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
        initialRegion={
          location
            ? {
                latitude: location.latitude,
                longitude: location.longitude,
                latitudeDelta: 0.015,
                longitudeDelta: 0.008,
              }
            : LAGOS_REGION
        }
        showsUserLocation={false}
        showsMyLocationButton={false}
        showsCompass={false}
        showsPointsOfInterests={false}
        mapPadding={{ top: 140, bottom: collapsedHeight, left: 0, right: 0 }}
        onPress={() => bottomSheetRef.current?.snapToIndex(0)}
        onPanDrag={() => bottomSheetRef.current?.snapToIndex(0)}
        onRegionChangeComplete={handleRegionChange}
      >
        {location && (
          <UserLocationMarker
            latitude={location.latitude}
            longitude={location.longitude}
          />
        )}
        {mapRoute && (
          <RoutePolyline
            pickup={mapRoute.pickup}
            dropoff={mapRoute.dropoff}
            route={deliveryRoute ? liveRoute : undefined}
            hidePickupMarker={!!deliveryRoute}
            showInfoChip
          />
        )}
      </MapView>

      {/* Recenter button */}
      {showRecenter && location && (
        <Pressable
          onPress={handleRecenter}
          style={{
            position: "absolute",
            right: 20,
            bottom: collapsedHeight + 20,
            zIndex: 20,
            backgroundColor: "#fff",
            width: 48,
            height: 48,
            borderRadius: 24,
            alignItems: "center",
            justifyContent: "center",
            borderWidth: 1,
            borderColor: "#F3F4F6",
            shadowColor: "#000",
            shadowOffset: { width: 0, height: 1 },
            shadowOpacity: 0.05,
            shadowRadius: 2,
            elevation: 2,
          }}
        >
          <Gps size={22} color={COLORS.primary} variant="Bold" />
        </Pressable>
      )}

      {/* Header */}
      <View
        className="bg-white rounded-b-[32px] z-10 w-full absolute top-0"
        style={{
          paddingTop: Math.max(insets.top, 16),
          paddingBottom: 24,
          paddingHorizontal: 20,
          shadowColor: "#000",
          shadowOffset: { width: 0, height: 1 },
          shadowOpacity: 0.05,
          shadowRadius: 2,
          elevation: 2,
        }}
      >
        <View className="flex-row items-center justify-between">
          <View className="flex-row items-center gap-3">
            <Avatar
              uri={riderProfile?.profilePhotoUrl as string | undefined}
              name={riderName}
              size="md"
            />
            <View>
              <Text className="text-xs font-sans text-gray-500 tracking-widest mb-0.5">
                {getGreeting()}
              </Text>
              <Text className="text-lg font-sans-bold text-gray-900 leading-tight">
                {riderName}
              </Text>
            </View>
          </View>

          <View className="flex-row items-center gap-2">
            <Pressable
              onPress={() => router.push("/notifications" as any)}
              style={{
                backgroundColor: "#F9FAFB",
                padding: 12,
                borderRadius: 9999,
                borderWidth: 1,
                borderColor: "#F3F4F6",
                shadowColor: "#000",
                shadowOffset: { width: 0, height: 1 },
                shadowOpacity: 0.05,
                shadowRadius: 2,
                elevation: 2,
              }}
            >
              {unreadCount > 0 && (
                <View className="absolute top-3 right-3.5 w-2 h-2 rounded-full bg-red-500 z-10 border border-white" />
              )}
              <Notification size={20} color={COLORS.primary} variant="Bold" />
            </Pressable>
          </View>
        </View>
      </View>

      {/* Bottom Sheet */}
      <BottomSheet
        key={sheetKey}
        ref={bottomSheetRef}
        index={0}
        animatedIndex={sheetIndex}
        // Open in place rather than animating up from closed; see sheetIndex.
        animateOnMount={false}
        snapPoints={snapPoints}
        enableDynamicSizing={false}
        enablePanDownToClose={false}
        // With system animations off, the library can skip a move and leave the
        // sheet closed, so always run them.
        overrideReduceMotion={ReduceMotion.Never}
        handleIndicatorStyle={{
          backgroundColor: "#D1D5DB",
          width: 40,
          height: 4,
        }}
        containerStyle={{ zIndex: 99, elevation: 99 }}
        backgroundStyle={{
          borderRadius: 32,
          backgroundColor: "#F9FAFB",
          borderWidth: 1,
          borderColor: "#F3F4F6",
        }}
      >
        <RiderBottomSheetContent
          mode={mode}
          isOnline={isOnline}
          onToggle={handleToggleOnline}
          offlineReason={riderProfile?.offlineReason}
          onFixLocation={() => void ensureLocationReady()}
          requests={requests}
          onAccept={handleAccept}
          onReject={handleReject}
          onRequestPress={handleRequestPress}
          activeOrder={activeOrder}
          stops={stops}
          onStatusUpdate={handleStatusUpdate}
          onConditionConfirm={handleConditionConfirm}
          onChat={() => {
            if (activeOrder)
              router.push(`/chat?orderId=${activeOrder.id}` as any);
          }}
          onCancelDelivery={handleCancelDelivery}
          onDeliveryDone={handleDeliveryDone}
          completedEarningsKobo={
            completedOrder ? riderEarning(completedOrder) : 0
          }
        />
      </BottomSheet>
    </View>
  );
}
