import BottomSheet from "@gorhom/bottom-sheet";
import type { RiderProfile } from "@goshats/types";
import { Avatar, TAB_BAR_HEIGHT, tabBarBottom, useSheetKey } from "@goshats/ui";
import { router } from "expo-router";
import {
  Add,
  ArrowDown2,
  Gps,
  Location,
  Notification,
  SearchNormal1,
} from "iconsax-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Modal,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import MapView, { PROVIDER_GOOGLE } from "react-native-maps";
import { ReduceMotion, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import BottomSheetContent from "../../../components/home/BottomSheetContent";
import RegionPickerModal from "../../../components/home/RegionPickerModal";
import PlacesAutocomplete from "../../../components/map/PlacesAutocomplete";
import RiderInfoCard from "../../../components/map/RiderInfoCard";
import RiderMarker from "../../../components/map/RiderMarker";
import UserLocationMarker from "../../../components/map/UserLocationMarker";
import { COLORS } from "../../../constants/theme";
import { useLocation } from "../../../hooks/use-location";
import { useNearbyRiders } from "../../../hooks/use-nearby-riders";
import { useNotifications } from "../../../hooks/use-notifications";
import type { PlaceDetails } from "../../../lib/maps";
import { useAuthStore } from "../../../store/auth-store";
import { useBookingStore } from "../../../store/booking-store";
import { useLocationStore } from "../../../store/location-store";
import { useMapStore } from "../../../store/map-store";
import { useOrderStore } from "../../../store/order-store";

const ABUJA_REGION = {
  latitude: 9.0765,
  longitude: 7.3986,
  latitudeDelta: 0.0922,
  longitudeDelta: 0.0421,
};

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

export default function HomeScreen() {
  const insets = useSafeAreaInsets();
  const { userProfile } = useAuthStore();
  const bottomSheetRef = useRef<BottomSheet>(null);
  const mapRef = useRef<MapView>(null);

  // The collapsed sheet must show the booking card and the title under it above
  // the tab bar.
  // A plain 25% left it partly behind the tabs, since they sit at a fixed
  // offset from the bottom.
  const { height: windowHeight, fontScale } = useWindowDimensions();
  const collapsedHeight = Math.max(
    windowHeight * 0.25,
    tabBarBottom(insets.bottom) +
      TAB_BAR_HEIGHT +
      40 + // drag handle and the content's top spacing
      Math.max(48, 42 * fontScale) + 34 + // booking card: icon or two text lines, plus padding
      32 + 28 * fontScale + // the title under the card
      12, // gap between the title and the tabs
  );
  const snapPoints = useMemo(
    () => [
      collapsedHeight,
      Math.max(windowHeight * 0.5, collapsedHeight + 80),
      Math.max(windowHeight * 0.9, collapsedHeight + 160),
    ],
    [collapsedHeight, windowHeight],
  );

  // Booking starts from this sheet, so it must never stay hidden: see
  // useSheetKey for when it isn't drawn, and this for when it settles closed.
  const sheetKey = useSheetKey();
  const sheetIndex = useSharedValue(-1);
  useEffect(() => {
    const timer = setInterval(() => {
      if (sheetIndex.get() < 0) bottomSheetRef.current?.snapToIndex(0);
    }, 1000);
    return () => clearInterval(timer);
  }, [sheetIndex]);

  // Location + riders
  const { location, heading } = useLocation();
  const { riders } = useNearbyRiders(10);
  const { unreadCount } = useNotifications();

  // Map UI state
  const selectedRiderId = useMapStore((s) => s.selectedRiderId);
  const setSelectedRider = useMapStore((s) => s.setSelectedRider);
  const clearSelectedRider = useMapStore((s) => s.clearSelectedRider);

  // Booking
  const { setDropoff, setPickup, resetBooking } = useBookingStore();

  // Search modal
  const [showSearch, setShowSearch] = useState(false);
  const [showRegion, setShowRegion] = useState(false);

  // Region browsing — overrides device location for the map + nearby riders
  const viewLocation = useLocationStore((s) => s.viewLocation);
  const viewLabel = useLocationStore((s) => s.viewLabel);
  const setViewLocation = useLocationStore((s) => s.setViewLocation);
  const clearViewLocation = useLocationStore((s) => s.clearViewLocation);

  // Recenter button — shows when user pans away
  const [showRecenter, setShowRecenter] = useState(false);

  // Animate to user location on first fix
  const hasAnimatedRef = useRef(false);
  if (location && !hasAnimatedRef.current && !viewLocation && mapRef.current) {
    hasAnimatedRef.current = true;
    mapRef.current.animateToRegion(
      {
        latitude: location.latitude,
        longitude: location.longitude,
        latitudeDelta: 0.02,
        longitudeDelta: 0.01,
      },
      800,
    );
  }

  // Animate when viewLocation changes (browsing another region)
  useEffect(() => {
    if (!viewLocation || !mapRef.current) return;
    mapRef.current.animateToRegion(
      {
        latitude: viewLocation.latitude,
        longitude: viewLocation.longitude,
        latitudeDelta: 0.05,
        longitudeDelta: 0.025,
      },
      700,
    );
  }, [viewLocation]);

  const handleRiderPress = useCallback(
    (rider: RiderProfile) => {
      setSelectedRider(rider.uid);
      // Collapse bottom sheet to make room for rider card
      bottomSheetRef.current?.snapToIndex(0);
      if (rider.currentLocation && mapRef.current) {
        mapRef.current.animateToRegion(
          {
            latitude: rider.currentLocation.latitude,
            longitude: rider.currentLocation.longitude,
            latitudeDelta: 0.01,
            longitudeDelta: 0.005,
          },
          500,
        );
      }
    },
    [setSelectedRider],
  );

  const handleBookRider = useCallback(
    (rider: RiderProfile) => {
      clearSelectedRider();
      resetBooking();
      // Pre-select this rider
      useBookingStore
        .getState()
        .setRider(
          rider.uid,
          rider.tier,
          rider.tier === "premium" ? 1.5 : rider.tier === "express" ? 2.0 : 1.0,
        );
      if (location) {
        setPickup({
          address: "",
          location: {
            latitude: location.latitude,
            longitude: location.longitude,
          },
          contactName: userProfile?.otherName
            ? `${userProfile.otherName} ${userProfile.surname ?? ""}`.trim()
            : "",
          contactPhone: "",
          notes: "",
        });
      }
      router.push("/(booking)/location" as any);
    },
    [clearSelectedRider, resetBooking, setPickup, location, userProfile],
  );

  const handlePlaceSelected = useCallback(
    (place: PlaceDetails) => {
      setShowSearch(false);
      // Set dropoff from search, pickup from current location, then navigate
      resetBooking();
      setDropoff({
        address: place.address,
        location: { latitude: place.latitude, longitude: place.longitude },
        contactName: "",
        contactPhone: "",
        notes: "",
      });
      if (location) {
        setPickup({
          address: "",
          location: {
            latitude: location.latitude,
            longitude: location.longitude,
          },
          contactName: userProfile?.otherName
            ? `${userProfile.otherName} ${userProfile.surname ?? ""}`.trim()
            : "",
          contactPhone: "",
          notes: "",
        });
      }
      router.push("/(booking)/location" as any);
    },
    [location, userProfile, resetBooking, setDropoff, setPickup],
  );

  const handleMapPress = useCallback(() => {
    if (selectedRiderId) {
      clearSelectedRider();
    }
  }, [selectedRiderId, clearSelectedRider]);

  const handleRegionChange = useCallback(
    (region: { latitude: number; longitude: number }) => {
      // While browsing a remote region, the recenter button always shows
      // so the user can return to their device location.
      if (viewLocation) {
        setShowRecenter(true);
        return;
      }
      if (!location) return;
      const drift =
        Math.abs(region.latitude - location.latitude) +
        Math.abs(region.longitude - location.longitude);
      setShowRecenter(drift > 0.003);
    },
    [location, viewLocation],
  );

  const handleRecenter = useCallback(() => {
    if (viewLocation) {
      clearViewLocation();
    }
    if (!location || !mapRef.current) return;
    mapRef.current.animateToRegion(
      {
        latitude: location.latitude,
        longitude: location.longitude,
        latitudeDelta: 0.02,
        longitudeDelta: 0.01,
      },
      600,
    );
    setShowRecenter(false);
  }, [location, viewLocation, clearViewLocation]);

  const handleRegionSelected = useCallback(
    (place: PlaceDetails) => {
      setViewLocation(place.latitude, place.longitude, place.address);
    },
    [setViewLocation],
  );

  const selectedRider = riders.find((r) => r.uid === selectedRiderId) ?? null;
  const activeOrder = useOrderStore((s) => s.activeOrder);

  return (
    <View className="flex-1 bg-gray-50">
      {/* Map */}
      <MapView
        ref={mapRef}
        provider={PROVIDER_GOOGLE}
        style={StyleSheet.absoluteFill}
        initialRegion={
          location
            ? {
                latitude: location.latitude,
                longitude: location.longitude,
                latitudeDelta: 0.02,
                longitudeDelta: 0.01,
              }
            : ABUJA_REGION
        }
        showsUserLocation={false}
        showsMyLocationButton={false}
        showsCompass={false}
        showsPointsOfInterests={false}
        mapPadding={{ top: 180, bottom: collapsedHeight, left: 0, right: 0 }}
        onPress={handleMapPress}
        onRegionChangeComplete={handleRegionChange}
      >
        {/* User location */}
        {location && (
          <UserLocationMarker
            latitude={location.latitude}
            longitude={location.longitude}
            heading={heading}
          />
        )}

        {/* Nearby riders */}
        {riders.map((rider) => (
          <RiderMarker
            key={rider.uid}
            rider={rider}
            onPress={handleRiderPress}
          />
        ))}
      </MapView>

      {/* Recenter button */}
      {(showRecenter || viewLocation) && (
        <Pressable
          onPress={handleRecenter}
          className="absolute right-5 z-20 bg-white w-12 h-12 rounded-full items-center justify-center shadow-sm border border-gray-100 active:bg-gray-50"
          style={{ bottom: collapsedHeight + 12 }}
        >
          <Gps size={22} color={COLORS.primary} variant="Bold" />
        </Pressable>
      )}

      {/* Top Header */}
      <View
        className="bg-white rounded-b-[32px] shadow-sm z-10 w-full absolute top-0"
        style={{
          paddingTop: Math.max(insets.top, 16),
          paddingBottom: 24,
          paddingHorizontal: 20,
        }}
      >
        <View className="flex-row items-center justify-between">
          <View className="flex-row items-center gap-3">
            <Avatar
              uri={userProfile?.profilePhotoUrl as string | undefined}
              name={userProfile?.otherName || ""}
              size="md"
            />
            <View>
              <Text className="text-xs font-sans text-gray-500 tracking-widest mb-0.5">
                {getGreeting()}
              </Text>
              <Text className="text-lg font-sans-bold text-gray-900 leading-tight">
                {userProfile?.otherName || ""} {userProfile?.surname || ""}
              </Text>
            </View>
          </View>
          <Pressable
            onPress={() => router.push("/notifications" as any)}
            className="bg-gray-50 p-3 rounded-full border border-gray-100 shadow-sm active:bg-gray-100"
          >
            {unreadCount > 0 && (
              <View className="absolute top-3 right-3.5 w-2 h-2 rounded-full bg-red-500 z-10 border border-white" />
            )}
            <Notification size={20} color={COLORS.primary} variant="Bold" />
          </Pressable>
        </View>

        {/* Region chip — switch the map + nearby riders to another area */}
        <Pressable
          onPress={() => setShowRegion(true)}
          className="mt-5 self-start flex-row items-center bg-primary/10 rounded-full pl-2.5 pr-3 py-1.5 active:opacity-80"
        >
          <Location size={14} color={COLORS.primary} variant="Bold" />
          <Text
            className="font-sans-semibold text-[12px] text-primary mx-1.5 max-w-[180px]"
            numberOfLines={1}
          >
            {viewLabel ?? "Near you"}
          </Text>
          <ArrowDown2 size={12} color={COLORS.primary} variant="Bold" />
        </Pressable>

        {/* Search Bar */}
        <Pressable
          onPress={() => setShowSearch(true)}
          className="mt-3 flex-row items-center bg-gray-50 rounded-full px-4 py-3 border border-gray-100 shadow-sm active:bg-gray-100"
        >
          <SearchNormal1 size={18} color="#9CA3AF" />
          <Text className="flex-1 ml-3 font-sans text-gray-400 text-[13px]">
            Where are you sending to?
          </Text>
          <View className="bg-primary p-1.5 rounded-full ml-2">
            <Add size={18} color="#FFFFFF" variant="Linear" />
          </View>
        </Pressable>
      </View>

      {/* Rider Info Card */}
      {selectedRider && (
        <RiderInfoCard
          rider={selectedRider}
          onBook={handleBookRider}
          onDismiss={clearSelectedRider}
          bottomOffset={collapsedHeight + 22}
        />
      )}

      {/* Bottom Sheet */}
      <BottomSheet
        key={sheetKey}
        ref={bottomSheetRef}
        index={0}
        animatedIndex={sheetIndex}
        animateOnMount={false}
        // With system animations off, the library can skip a move and leave the
        // sheet closed, so always run them.
        overrideReduceMotion={ReduceMotion.Never}
        snapPoints={snapPoints}
        // v5 defaults this to true, which sizes the sheet from its content
        // and ignores the percentage snapPoints above. The content is a
        // BottomSheetScrollView, which measures as zero-height on Android —
        // collapsing the sheet out of sight. The rider dashboard already
        // pins this off; the customer home screen was missed.
        enableDynamicSizing={false}
        enablePanDownToClose={false}
        handleIndicatorStyle={{
          backgroundColor: "#D1D5DB",
          width: 40,
          height: 4,
        }}
        containerStyle={{ zIndex: 99, elevation: 99 }}
        backgroundStyle={{ borderRadius: 32, backgroundColor: "#F9FAFB" }}
      >
        <BottomSheetContent
          riderCount={riders.length}
          activeOrder={activeOrder}
        />
      </BottomSheet>

      {/* Search Modal */}
      <Modal
        visible={showSearch}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setShowSearch(false)}
      >
        <View
          className="flex-1 bg-gray-50"
          style={{ paddingTop: Math.max(insets.top, 16) }}
        >
          <View className="px-5">
            <View className="flex-row items-center mb-4">
              <Text className="flex-1 font-sans-bold text-xl text-gray-900">
                Search location
              </Text>
              <Pressable
                onPress={() => setShowSearch(false)}
                className="active:opacity-80"
              >
                <Text className="font-sans-semibold text-sm text-primary">
                  Cancel
                </Text>
              </Pressable>
            </View>

            <PlacesAutocomplete
              placeholder="Where are you going?"
              onPlaceSelected={handlePlaceSelected}
              autoFocus
            />
          </View>
        </View>
      </Modal>

      {/* Region Picker Modal */}
      <RegionPickerModal
        visible={showRegion}
        onClose={() => setShowRegion(false)}
        onSelect={handleRegionSelected}
      />
    </View>
  );
}
