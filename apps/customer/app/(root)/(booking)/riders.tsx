import { COLORS } from "@/constants/theme";
import { useNearbyRiders } from "@/hooks/use-nearby-riders";
import { Skeleton , Avatar, Header, StarRating, TierBadge } from "@goshats/ui";
import { formatDistance, formatDuration, formatNaira } from "@/lib/format";
import { haversineDistance } from "@/lib/geo";
import { calculateRouteDistance } from "@/lib/maps";
import { calculateFare } from "@/lib/pricing";
import { useBookingStore } from "@/store/booking-store";
import { useLocationStore } from "@/store/location-store";
import { usePricingStore } from "@/store/pricing-store";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import type { RiderProfile } from "@goshats/types";
import { router } from "expo-router";
import { Car } from "iconsax-react-native";
import React, { useEffect, useMemo, useState } from "react";
import {
  FlatList,
  Platform,
  Pressable,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

export default function RidersScreen() {
  const pickup = useBookingStore((s) => s.pickup);
  const dropoff = useBookingStore((s) => s.dropoff);
  const extraStops = useBookingStore((s) => s.extraStops);
  const selectedRiderId = useBookingStore((s) => s.selectedRiderId);
  const selectedRiderTier = useBookingStore((s) => s.selectedRiderTier);
  const setRider = useBookingStore((s) => s.setRider);
  const setPricing = useBookingStore((s) => s.setPricing);
  const currentLocation = useLocationStore((s) => s.currentLocation);
  const pricingSettings = usePricingStore((s) => s.settings);
  const isPricingLoaded = usePricingStore((s) => s.isLoaded);
  // Around the pickup, which can be far from where the customer is now.
  const { riders, isLoading, error, refetch } = useNearbyRiders(
    10,
    pickup?.location,
  );

  const [routeDistance, setRouteDistance] = useState<number | null>(null);
  const [routeDuration, setRouteDuration] = useState<number | null>(null);
  const [loadingRoute, setLoadingRoute] = useState(true);
  const [routeAttempt, setRouteAttempt] = useState(0);

  useEffect(() => {
    if (!pickup?.location || !dropoff?.location) {
      setLoadingRoute(false);
      return;
    }
    setLoadingRoute(true);
    calculateRouteDistance(
      pickup.location,
      dropoff.location,
      extraStops.map((stop) => stop.location),
    )
      .then((result) => {
        if (result) {
          setRouteDistance(result.distanceMeters);
          setRouteDuration(result.durationSeconds);
        }
      })
      .catch(() => {}) // no fare: the screen says so and offers another try
      .finally(() => setLoadingRoute(false));
  }, [pickup, dropoff, extraStops, routeAttempt]);

  const sortedRiders = useMemo(() => {
    const loc = pickup?.location || currentLocation;
    if (!loc) return riders;
    return [...riders].sort((a, b) => {
      if (!a.currentLocation || !b.currentLocation) return 0;
      const distA = haversineDistance(
        loc.latitude,
        loc.longitude,
        a.currentLocation.latitude,
        a.currentLocation.longitude,
      );
      const distB = haversineDistance(
        loc.latitude,
        loc.longitude,
        b.currentLocation.latitude,
        b.currentLocation.longitude,
      );
      return distA - distB;
    });
  }, [riders, pickup, currentLocation]);

  const handleSelectRider = (rider: RiderProfile) => {
    const multiplier = pricingSettings?.tierMultipliers[rider.tier] ?? 1.0;
    setRider(rider.uid, rider.tier, multiplier);
  };

  // Pricing has to be derived, not captured at tap time. The route resolves
  // asynchronously and settings arrive over a snapshot, so selecting a rider
  // before either landed used to skip setPricing entirely and leave the store
  // at its 0 defaults. The customer was still charged correctly — the server
  // prices the charge itself — but the order recorded a 0 fare, and
  // payoutOnDelivery caps the rider's earnings to the order's fare, so the
  // rider was paid nothing.
  useEffect(() => {
    if (!selectedRiderId) return;
    if (!pricingSettings || routeDistance == null || routeDuration == null) return;

    const pricing = calculateFare(
      pricingSettings,
      routeDistance,
      selectedRiderTier,
      extraStops.length,
    );
    setPricing({
      ...pricing,
      estimatedDistanceMeters: routeDistance,
      estimatedDurationSeconds: routeDuration,
    });
  }, [
    selectedRiderId,
    selectedRiderTier,
    pricingSettings,
    routeDistance,
    routeDuration,
    extraStops.length,
    setPricing,
  ]);

  // Without settings/pricing there is no fare to show and the server would
  // reject the charge on acceptance, so booking has to stop here rather than
  // fail later with the customer already committed. The route matters just as
  // much: no distance means no fare, and the order would be written with 0.
  const priceReady = isPricingLoaded && routeDistance != null;
  // A rider picked earlier may have gone offline or taken another job since.
  const selectedIsHere = riders.some((r) => r.uid === selectedRiderId);
  const canContinue = selectedIsHere && priceReady;

  const handleContinue = () => {
    if (!canContinue) return;
    router.push("/(booking)/summary" as any);
  };

  const renderRider = ({ item: rider }: { item: RiderProfile }) => {
    const isSelected = selectedRiderId === rider.uid;
    const isBike =
      rider.vehicleType === "motorcycle" || rider.vehicleType === "bicycle";

    const loc = pickup?.location || currentLocation;
    const riderDistKm =
      loc && rider.currentLocation
        ? haversineDistance(
            loc.latitude,
            loc.longitude,
            rider.currentLocation.latitude,
            rider.currentLocation.longitude,
          )
        : null;
    const etaMin = riderDistKm
      ? Math.max(1, Math.round((riderDistKm / 25) * 60))
      : null;

    const fare =
      pricingSettings && routeDistance != null
        ? calculateFare(pricingSettings, routeDistance, rider.tier, extraStops.length)
        : null;

    return (
      <Pressable
        onPress={() => handleSelectRider(rider)}
        style={{
          marginHorizontal: 20,
          marginBottom: 12,
          padding: 16,
          borderRadius: 20,
          borderWidth: 2,
          borderColor: isSelected ? COLORS.primary : "#F3F4F6",
          backgroundColor: "#FFFFFF",
        }}
      >
        <View className="flex-row items-center">
          <Avatar
            uri={rider.profilePhotoUrl}
            name={`${rider.otherName} ${rider.surname}`}
            size="lg"
          />

          <View className="flex-1 ml-3">
            <View className="flex-row items-center justify-between">
              <Text
                className="font-sans-bold text-base text-gray-900"
                numberOfLines={1}
              >
                {rider.otherName}
              </Text>
              <TierBadge tier={rider.tier} />
            </View>

            <View className="flex-row items-center mt-1 gap-2">
              <StarRating rating={rider.averageRating} size={12} />
              <Text className="font-sans text-xs text-gray-500">
                {(rider.averageRating ?? 0).toFixed(1)}
              </Text>
              <View className="w-1 h-1 rounded-full bg-gray-300" />
              <Text className="font-sans text-xs text-gray-500">
                {rider.totalTrips} trips
              </Text>
            </View>
          </View>

          {fare && (
            <View className="items-end">
              <Text className="font-sans-bold text-base text-gray-900">
                {formatNaira(fare.totalAmountKobo)}
              </Text>
              {etaMin && (
                <Text className="font-sans text-xs text-primary mt-0.5">
                  {etaMin} min away
                </Text>
              )}
            </View>
          )}
        </View>

        <View className="flex-row items-center mt-3 gap-3">
          <View className="flex-row items-center bg-gray-50 rounded-full px-3 py-1.5">
            {isBike ? (
              <MaterialCommunityIcons
                name={rider.vehicleType === "bicycle" ? "bicycle" : "motorbike"}
                size={14}
                color="#6B7280"
              />
            ) : (
              <Car size={14} color="#6B7280" variant="Linear" />
            )}
            <Text className="font-sans text-xs text-gray-600 ml-1.5">
              {rider.vehicleModel}
            </Text>
          </View>
          <Text className="font-sans text-xs text-gray-400">
            {rider.vehiclePlate}
          </Text>
          {riderDistKm != null && (
            <>
              <View className="w-1 h-1 rounded-full bg-gray-300" />
              <Text className="font-sans text-xs text-gray-500">
                {formatDistance(riderDistKm * 1000)} away
              </Text>
            </>
          )}
        </View>
      </Pressable>
    );
  };

  return (
    <SafeAreaView
      style={{ flex: 1, backgroundColor: "#F9FAFB" }}
      edges={["top"]}
    >
      <Header title="Choose a rider" onBack={() => router.back()} />

      {routeDistance != null && routeDuration != null && (
        <View className="flex-row items-center justify-center py-3 gap-4 border-b border-gray-100">
          <Text className="font-sans-semibold text-sm text-gray-600">
            {formatDistance(routeDistance)}
          </Text>
          <View className="w-1 h-1 rounded-full bg-gray-300" />
          <Text className="font-sans-semibold text-sm text-primary">
            ~{formatDuration(routeDuration)}
          </Text>
        </View>
      )}

      {loadingRoute || isLoading ? (
        <View style={{ paddingTop: 16, paddingHorizontal: 20 }}>
          {[0, 1, 2].map((i) => (
            <View
              key={i}
              style={{
                backgroundColor: "#fff",
                borderRadius: 20,
                padding: 16,
                marginBottom: 12,
                flexDirection: "row",
                alignItems: "center",
                gap: 12,
              }}
            >
              <Skeleton width={52} height={52} borderRadius={26} />
              <View style={{ flex: 1, gap: 8 }}>
                <Skeleton height={13} width="50%" borderRadius={6} />
                <Skeleton height={11} width="35%" borderRadius={6} />
                <Skeleton height={11} width="60%" borderRadius={6} />
              </View>
              <Skeleton width={70} height={36} borderRadius={18} />
            </View>
          ))}
        </View>
      ) : error ? (
        <View style={{ margin: 20, padding: 16, backgroundColor: "#FEF2F2", borderRadius: 16 }}>
          <Text style={{ fontFamily: "PolySans-Median", fontSize: 13, color: "#EF4444", marginBottom: 8 }}>
            Couldn&apos;t find riders. Check your connection and try again.
          </Text>
          <Pressable onPress={refetch}>
            <Text style={{ fontFamily: "PolySans-Bulky", fontSize: 13, color: COLORS.primary }}>Retry</Text>
          </Pressable>
        </View>
      ) : sortedRiders.length === 0 ? (
        <View className="flex-1 items-center justify-center px-10">
          <Text className="font-sans-bold text-lg text-gray-900 text-center">
            No riders available
          </Text>
          <Text className="font-sans text-sm text-gray-500 text-center mt-2">
            All riders near your pickup are busy or offline. Keep this open and
            they show up here as soon as they are free.
          </Text>
          <Pressable
            onPress={refetch}
            accessibilityRole="button"
            className="mt-5 bg-primary/10 rounded-full px-6 py-3 active:opacity-70"
          >
            <Text className="font-sans-bold text-sm text-primary">
              Check again
            </Text>
          </Pressable>
        </View>
      ) : (
        <FlatList
          data={sortedRiders}
          keyExtractor={(item) => item.uid}
          renderItem={renderRider}
          extraData={selectedRiderId}
          contentContainerStyle={{ paddingTop: 16, paddingBottom: 120 }}
          showsVerticalScrollIndicator={false}
        />
      )}

      <View
        style={{
          paddingHorizontal: 20,
          paddingTop: 16,
          backgroundColor: "#F9FAFB",
          borderTopWidth: 1,
          borderTopColor: "#F3F4F6",
          paddingBottom: Platform.OS === "ios" ? 36 : 52,
        }}
      >
        {!priceReady && !loadingRoute && (
          <Pressable
            onPress={() => setRouteAttempt((n) => n + 1)}
            accessibilityRole="button"
            hitSlop={8}
          >
            <Text className="font-sans text-sm text-center text-red-500 mb-3">
              We couldn&apos;t work out the fare for this trip.{" "}
              <Text className="font-sans-bold text-primary">Try again</Text>
            </Text>
          </Pressable>
        )}
        <Pressable
          onPress={handleContinue}
          disabled={!canContinue}
          style={{
            paddingVertical: 16,
            borderRadius: 9999,
            alignItems: "center",
            backgroundColor: canContinue ? COLORS.primary : "#E5E7EB",
          }}
        >
          <Text
            className={`font-sans-bold text-base ${canContinue ? "text-white" : "text-gray-400"}`}
          >
            Continue
          </Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}
