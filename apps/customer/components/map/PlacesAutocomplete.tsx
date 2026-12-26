import { CloseCircle, Location } from "iconsax-react-native";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  Keyboard,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import {
  getPlaceDetails,
  getPlaceSuggestions,
  type PlaceDetails,
  type PlaceSuggestion,
} from "@/lib/maps";
import { useLocationStore } from "@/store/location-store";
import { COLORS } from "@/constants/theme";

interface PlacesAutocompleteProps {
  placeholder?: string;
  onPlaceSelected: (place: PlaceDetails) => void;
  onClear?: () => void;
  initialValue?: string;
  autoFocus?: boolean;
  containerClassName?: string;
}

export default function PlacesAutocomplete({
  placeholder = "Search for a location",
  onPlaceSelected,
  onClear,
  initialValue = "",
  autoFocus = false,
  containerClassName = "",
}: PlacesAutocompleteProps) {
  const [query, setQuery] = useState(initialValue);
  const [suggestions, setSuggestions] = useState<PlaceSuggestion[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [showResults, setShowResults] = useState(false);
  const [notice, setNotice] = useState<"empty" | "failed" | null>(null);
  // Goes up with every change, so a slow answer to older text is ignored.
  const searchId = useRef(0);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentLocation = useLocationStore((s) => s.currentLocation);

  const cancelSearch = useCallback(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    searchId.current += 1;
    setIsLoading(false);
    setNotice(null);
  }, []);

  useEffect(
    () => () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      searchId.current += 1;
    },
    [],
  );

  const searchPlaces = useCallback(
    (text: string) => {
      cancelSearch();
      const id = searchId.current;

      if (text.trim().length < 2) {
        setSuggestions([]);
        setShowResults(false);
        return;
      }

      setIsLoading(true);
      setShowResults(true);
      debounceRef.current = setTimeout(async () => {
        const search = () =>
          getPlaceSuggestions(text.trim(), currentLocation ?? undefined);
        try {
          // One quiet retry: a single dropped request is common on mobile data.
          const results = await search().catch(search);
          if (id !== searchId.current) return;
          setSuggestions(results);
          setNotice(results.length > 0 ? null : "empty");
        } catch {
          if (id !== searchId.current) return;
          setSuggestions([]);
          setNotice("failed");
        }
        setIsLoading(false);
      }, 300);
    },
    [cancelSearch, currentLocation]
  );

  const handleChangeText = useCallback(
    (text: string) => {
      setQuery(text);
      searchPlaces(text);
    },
    [searchPlaces]
  );

  const handleSelect = useCallback(
    async (suggestion: PlaceSuggestion) => {
      Keyboard.dismiss();
      cancelSearch();
      setQuery(suggestion.mainText);
      setShowResults(false);
      setSuggestions([]);

      const details = await getPlaceDetails(suggestion.placeId).catch(() => null);
      if (!details) {
        setQuery("");
        Alert.alert(
          "Couldn't load that place",
          "Check your internet and search again.",
        );
        return;
      }
      onPlaceSelected(details);
    },
    [cancelSearch, onPlaceSelected]
  );

  const handleClear = useCallback(() => {
    cancelSearch();
    setQuery("");
    setSuggestions([]);
    setShowResults(false);
    onClear?.();
  }, [cancelSearch, onClear]);

  return (
    <View className={`relative ${containerClassName}`} style={{ zIndex: 1000 }}>
      {/* Search Input */}
      <View className="flex-row items-center bg-white rounded-full px-4 border border-gray-100 shadow-sm">
        <Location size={20} color={COLORS.primary} variant="Bold" />
        <TextInput
          style={{
            flex: 1,
            marginLeft: 12,
            fontSize: 14,
            fontFamily: "PolySans-Neutral",
            color: "#111827",
            paddingVertical: 14,
          }}
          placeholder={placeholder}
          placeholderTextColor="#9CA3AF"
          value={query}
          onChangeText={handleChangeText}
          autoFocus={autoFocus}
          returnKeyType="search"
        />
        {query.length > 0 && (
          <Pressable onPress={handleClear} className="ml-2 active:opacity-80">
            <CloseCircle size={20} color="#9CA3AF" variant="Bold" />
          </Pressable>
        )}
      </View>

      {/* Results Dropdown */}
      {showResults && (
        <View
          className="absolute left-0 right-0 bg-white rounded-[24px] border border-gray-100 shadow-sm overflow-hidden"
          style={{ top: 56, zIndex: 1001 }}
        >
          <ScrollView
            keyboardShouldPersistTaps="handled"
            style={{ maxHeight: 260 }}
          >
            {suggestions.map((item) => (
              <Pressable
                key={item.placeId}
                onPress={() => handleSelect(item)}
                className="flex-row items-center px-4 py-3 border-b border-gray-50 active:bg-gray-50"
              >
                <View className="w-9 h-9 rounded-full bg-primary/10 items-center justify-center mr-3">
                  <Location size={16} color={COLORS.primary} variant="TwoTone" />
                </View>
                <View className="flex-1">
                  <Text
                    className="font-sans-semibold text-sm text-gray-900"
                    numberOfLines={1}
                  >
                    {item.mainText}
                  </Text>
                  <Text
                    className="font-sans text-xs text-gray-500 mt-0.5"
                    numberOfLines={1}
                  >
                    {item.secondaryText}
                  </Text>
                </View>
              </Pressable>
            ))}
          </ScrollView>

          {notice && (
            <Pressable
              onPress={() => searchPlaces(query)}
              disabled={notice === "empty"}
              accessibilityRole={notice === "failed" ? "button" : "text"}
              className="px-4 py-4 items-center active:bg-gray-50"
            >
              <Text className="font-sans text-sm text-gray-500 text-center">
                {notice === "empty"
                  ? "No places found. Try another name or a nearby street."
                  : "Search didn't work. Check your internet."}
              </Text>
              {notice === "failed" && (
                <Text className="font-sans-semibold text-sm text-primary mt-1">
                  Try again
                </Text>
              )}
            </Pressable>
          )}

          {isLoading && suggestions.length === 0 && (
            <View className="py-3 items-center">
              <Text className="font-sans text-xs text-gray-400">
                Searching...
              </Text>
            </View>
          )}
        </View>
      )}
    </View>
  );
}
