import { COLORS } from "@/constants/theme";
import { useRiderTrack } from "@/hooks/use-rider-track";
import { getDirectionsWithCoordinates } from "@/lib/maps";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import type { OrderStatus } from "@goshats/types";
import { metresBetween, useLiveRoute, useSmoothPosition, type LatLng } from "@goshats/ui";
import { Gps } from "iconsax-react-native";
import React, { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import MapView, { Marker, PROVIDER_GOOGLE } from "react-native-maps";
import RoutePolyline from "./RoutePolyline";

interface TrackingMapViewProps {
  orderId: string | null;
  destination: LatLng;
  pickup?: LatLng;
  riderLocation?: LatLng;
  status?: OrderStatus;
}

const FINISHED: (OrderStatus | undefined)[] = ["delivered", "cancelled"];

const chipShadow = {
  shadowColor: "#000",
  shadowOffset: { width: 0, height: 1 },
  shadowOpacity: 0.08,
  shadowRadius: 4,
  elevation: 2,
};

/** An icon has to be drawn once before the map may keep it as a picture. */
function useDrawing(): boolean {
  const [drawing, setDrawing] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setDrawing(false), 800);
    return () => clearTimeout(timer);
  }, []);
  return drawing;
}

/** Turning the bike itself would put it upside down going south, so only this
 *  pointer around it turns. */
function DirectionPointer({ position, heading }: { position: LatLng; heading: number }) {
  const drawing = useDrawing();
  return (
    <Marker
      coordinate={position}
      anchor={{ x: 0.5, y: 0.5 }}
      rotation={heading}
      flat
      tracksViewChanges={drawing}
      zIndex={1}
    >
      <View
        collapsable={false}
        style={{ width: 64, height: 64, alignItems: "center" }}
      >
        <MaterialCommunityIcons name="menu-up" size={24} color={COLORS.primary} style={{ marginTop: -6 }} />
      </View>
    </Marker>
  );
}

function RiderMarker({
  position,
  heading,
}: {
  position: LatLng;
  heading: number | null;
}) {
  const shown = useSmoothPosition(position);
  const drawing = useDrawing();

  return (
    <>
      {heading != null && <DirectionPointer position={shown} heading={heading} />}
      <Marker
        coordinate={shown}
        anchor={{ x: 0.5, y: 0.5 }}
        tracksViewChanges={drawing}
        zIndex={2}
      >
        <View
          style={{
            width: 36,
            height: 36,
            borderRadius: 18,
            backgroundColor: COLORS.primary,
            alignItems: "center",
            justifyContent: "center",
            borderWidth: 2,
            borderColor: "#fff",
          }}
        >
          <MaterialCommunityIcons name="motorbike" size={18} color="#fff" />
        </View>
      </Marker>
    </>
  );
}

function arrivalText(status: OrderStatus | undefined, seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (status === "accepted") return `${minutes} min to pickup`;
  if (status === "pending") return `${minutes} min from pickup`;
  return `${minutes} min away`;
}

export default function TrackingMapView({
  orderId,
  destination,
  pickup,
  riderLocation,
  status,
}: TrackingMapViewProps) {
  const mapRef = useRef<MapView>(null);
  const finished = FINISHED.includes(status);
  const { point, quietMinutes } = useRiderTrack(finished ? null : orderId);

  // Copied, not passed on: a rider's stored position is a Firestore GeoPoint,
  // which reaches the Android map without a latitude and takes the app down.
  const latest = finished ? null : (point?.location ?? riderLocation ?? null);
  const riderLat = latest?.latitude;
  const riderLng = latest?.longitude;
  const rider =
    riderLat != null && riderLng != null
      ? { latitude: riderLat, longitude: riderLng }
      : null;

  const beforePickup =
    status === "pending" || status === "accepted" || status === "arrived_pickup";
  const target = beforePickup ? (pickup ?? destination) : destination;
  const route = useLiveRoute(rider, target, getDirectionsWithCoordinates);

  // Follow the rider until the customer moves the map themselves.
  const [following, setFollowing] = useState(true);

  // Rider and destination both in view, closing in as they get nearer.
  const showLeg = () => {
    if (!rider) return;
    const from = rider;
    if (metresBetween(from, target) < 200) {
      // Fitting two points this close would zoom in to a single rooftop.
      mapRef.current?.animateCamera({ center: from, zoom: 16.5 }, { duration: 1000 });
      return;
    }
    mapRef.current?.fitToCoordinates([from, target], {
      edgePadding: { top: 130, right: 60, bottom: 70, left: 90 },
      animated: true,
    });
  };
  useEffect(() => {
    if (following) showLeg();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [riderLat, riderLng, target.latitude, target.longitude, following]);

  const speedKmh = point?.speedKmh ?? 0;
  const heading = point && speedKmh > 3 ? point.headingDegrees : null;

  return (
    <View style={{ flex: 1, overflow: "hidden", borderRadius: 24 }}>
      <MapView
        ref={mapRef}
        provider={PROVIDER_GOOGLE}
        style={StyleSheet.absoluteFill}
        initialRegion={{
          latitude: target.latitude,
          longitude: target.longitude,
          latitudeDelta: 0.02,
          longitudeDelta: 0.01,
        }}
        showsUserLocation={false}
        showsMyLocationButton={false}
        showsCompass={false}
        showsPointsOfInterests={false}
        scrollEnabled
        zoomEnabled
        pitchEnabled={false}
        rotateEnabled={false}
        onMapReady={showLeg}
        onPanDrag={() => setFollowing(false)}
      >
        <RoutePolyline
          pickup={rider ?? target}
          dropoff={target}
          route={route}
          hidePickupMarker
          showInfoChip={false}
        />
        {rider && <RiderMarker position={rider} heading={heading} />}
      </MapView>

      {!following && rider && (
        <Pressable
          onPress={() => setFollowing(true)}
          accessibilityRole="button"
          accessibilityLabel="Follow the rider"
          style={{
            position: "absolute",
            bottom: 12,
            left: 12,
            width: 44,
            height: 44,
            borderRadius: 22,
            backgroundColor: "#fff",
            alignItems: "center",
            justifyContent: "center",
            ...chipShadow,
          }}
        >
          <Gps size={20} color={COLORS.primary} variant="Bold" />
        </Pressable>
      )}

      {quietMinutes != null ? (
        <View
          style={{
            position: "absolute",
            bottom: 12,
            right: 12,
            backgroundColor: "#FFFBEB",
            borderRadius: 20,
            paddingHorizontal: 14,
            paddingVertical: 8,
            ...chipShadow,
          }}
        >
          <Text style={{ fontFamily: "PolySans-Median", fontSize: 12, color: "#92400E" }}>
            {quietMinutes < 1
              ? "Waiting for rider's signal"
              : `Rider last seen ${quietMinutes} min ago`}
          </Text>
        </View>
      ) : (
        route &&
        status !== "arrived_pickup" && (
          <View
            style={{
              position: "absolute",
              bottom: 12,
              right: 12,
              backgroundColor: "#fff",
              borderRadius: 20,
              paddingHorizontal: 14,
              paddingVertical: 8,
              ...chipShadow,
            }}
          >
            <Text style={{ fontFamily: "PolySans-Bulky", fontSize: 12, color: "#111827" }}>
              {arrivalText(status, route.durationSeconds)}
            </Text>
          </View>
        )
      )}
    </View>
  );
}
