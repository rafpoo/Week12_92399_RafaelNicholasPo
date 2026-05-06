import * as FileSystem from "expo-file-system/legacy";
import * as ImagePicker from "expo-image-picker";
import * as Location from "expo-location";
import { StatusBar } from "expo-status-bar";
import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Button,
  Dimensions,
  FlatList,
  Image,
  StyleSheet,
  Text,
  View,
} from "react-native";
import MapView, {
  MapPressEvent,
  Marker,
  MarkerDragStartEndEvent,
  Region,
  UrlTile,
} from "react-native-maps";
import { decode } from "base64-arraybuffer";
import { supabase } from "./lib/supabase";

type Coordinates = {
  latitude: number;
  longitude: number;
};

type PhotoRecord = {
  id: number;
  image_url: string;
  latitude: number;
  longitude: number;
  created_at: string;
};

const { height } = Dimensions.get("window");

export default function App() {
  const [location, setLocation] = useState<Coordinates | null>(null);
  const [isDraggingMarker, setIsDraggingMarker] = useState(false);
  const [photos, setPhotos] = useState<PhotoRecord[]>([]);
  const [uploading, setUploading] = useState(false);
  const [loadingLocation, setLoadingLocation] = useState(false);

  // ── Fetch saved photos from Supabase ──────────────────────────
  const fetchPhotos = async () => {
    try {
      const { data, error } = await supabase
        .from("photos")
        .select("*")
        .order("created_at", { ascending: false });

      if (error) {
        console.error("Error fetching photos:", error.message);
      } else {
        setPhotos(data ?? []);
      }
    } catch (e) {
      console.error("Failed to fetch photos:", e);
    }
  };

  useEffect(() => {
    fetchPhotos();
  }, []);

  // ── Map helpers (unchanged) ───────────────────────────────────
  const changeMarkerPosition = (coordinate: Coordinates): void => {
    setLocation(coordinate);
  };

  const handleMapPress = (event: MapPressEvent): void => {
    changeMarkerPosition(event.nativeEvent.coordinate);
  };

  const handleMarkerDragEnd = (event: MarkerDragStartEndEvent): void => {
    setIsDraggingMarker(false);
    changeMarkerPosition(event.nativeEvent.coordinate);
  };

  const getLocation = async (): Promise<void> => {
    setLoadingLocation(true);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();

      if (status !== "granted") {
        Alert.alert("Permission denied", "Permission to access location was denied");
        return;
      }

      // Try live GPS first, fall back to last known location
      let loc: Location.LocationObject | null = null;
      try {
        loc = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
        });
      } catch {
        // GPS unavailable — try cached/last-known position
        loc = await Location.getLastKnownPositionAsync();
      }

      if (!loc) {
        Alert.alert(
          "Location unavailable",
          "Could not determine your location. Please enable GPS/Location Services on your device and try again."
        );
        return;
      }

      setLocation({
        latitude: loc.coords.latitude,
        longitude: loc.coords.longitude,
      });
    } catch (err: any) {
      console.error("Location error:", err);
      Alert.alert("Location error", err.message ?? "Could not get location.");
    } finally {
      setLoadingLocation(false);
    }
  };

  // ── Take Photo & Upload ───────────────────────────────────────
  const takePhotoAndUpload = async () => {
    if (!location) {
      Alert.alert("Location required", "Get your location first before taking a photo.");
      return;
    }

    // Request camera permission
    const { status } = await ImagePicker.requestCameraPermissionsAsync();
    if (status !== "granted") {
      Alert.alert("Permission denied", "Camera permission is required to take photos.");
      return;
    }

    // Launch camera
    const result = await ImagePicker.launchCameraAsync({
      mediaTypes: ["images"],
      quality: 0.7,
    });

    if (result.canceled || !result.assets || result.assets.length === 0) {
      return; // User cancelled
    }

    const asset = result.assets[0];
    setUploading(true);

    try {
      // Read file as base64
      const base64 = await FileSystem.readAsStringAsync(asset.uri, {
        encoding: "base64",
      });

      // Generate unique filename
      const fileName = `${Date.now()}.jpg`;
      const filePath = `public/${fileName}`;

      // Upload to Supabase Storage
      const { error: uploadError } = await supabase.storage
        .from("photos")
        .upload(filePath, decode(base64), {
          contentType: "image/jpeg",
        });

      if (uploadError) {
        throw uploadError;
      }

      // Get public URL
      const { data: urlData } = supabase.storage
        .from("photos")
        .getPublicUrl(filePath);

      const imageUrl = urlData.publicUrl;

      // Insert record into photos table
      const { error: insertError } = await supabase.from("photos").insert({
        image_url: imageUrl,
        latitude: location.latitude,
        longitude: location.longitude,
      });

      if (insertError) {
        throw insertError;
      }

      Alert.alert("Success", "Photo uploaded successfully!");
      fetchPhotos(); // Refresh the list
    } catch (err: any) {
      console.error("Upload error:", err);
      Alert.alert("Upload failed", err.message ?? "Something went wrong.");
    } finally {
      setUploading(false);
    }
  };

  // ── Render ────────────────────────────────────────────────────
  const region: Region | undefined = location
    ? {
        latitude: location.latitude,
        longitude: location.longitude,
        latitudeDelta: 0.01,
        longitudeDelta: 0.01,
      }
    : undefined;

  const renderPhotoItem = ({ item }: { item: PhotoRecord }) => (
    <View style={styles.photoCard}>
      <Image source={{ uri: item.image_url }} style={styles.photoImage} />
      <View style={styles.photoInfo}>
        <Text style={styles.photoCoord}>
          📍 {item.latitude.toFixed(6)}, {item.longitude.toFixed(6)}
        </Text>
        <Text style={styles.photoDate}>
          🕒 {new Date(item.created_at).toLocaleString()}
        </Text>
      </View>
    </View>
  );

  return (
    <View style={styles.container}>
      <StatusBar style="auto" />

      {!location ? (
        <View style={styles.center}>
          <Text style={styles.title}>📸 GeoPhoto</Text>
          <Text style={styles.subtitle}>
            Capture photos with geolocation and save to Supabase
          </Text>
          <View style={{ marginTop: 16 }}>
            <Button
              title={loadingLocation ? "Getting Location…" : "Get Geo Location"}
              onPress={getLocation}
              disabled={loadingLocation}
            />
          </View>
          {loadingLocation && (
            <ActivityIndicator size="small" color="#2563eb" style={{ marginTop: 12 }} />
          )}
        </View>
      ) : (
        <>
          <MapView
            style={styles.map}
            initialRegion={region}
            onPress={handleMapPress}
            scrollEnabled={!isDraggingMarker}
          >
            <UrlTile urlTemplate="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />

            <Marker
              coordinate={location}
              draggable
              anchor={{ x: 0.5, y: 0.5 }}
              title="My Location"
              description="Tap the map or long-press and drag this marker"
              onDragStart={() => setIsDraggingMarker(true)}
              onDragEnd={handleMarkerDragEnd}
            >
              <View style={styles.markerTouchArea}>
                <View style={styles.markerOuter}>
                  <View style={styles.markerInner} />
                </View>
              </View>
            </Marker>
          </MapView>

          <View style={styles.info}>
            <Text>Latitude: {location.latitude}</Text>
            <Text>Longitude: {location.longitude}</Text>

            <View style={styles.buttonRow}>
              <View style={styles.buttonWrapper}>
                <Button title="Refresh Location" onPress={getLocation} />
              </View>
              <View style={styles.buttonWrapper}>
                <Button
                  title={uploading ? "Uploading…" : "📷 Take Photo"}
                  onPress={takePhotoAndUpload}
                  disabled={uploading}
                  color="#16a34a"
                />
              </View>
            </View>

            {uploading && (
              <ActivityIndicator
                size="small"
                color="#2563eb"
                style={{ marginTop: 8 }}
              />
            )}

            <Text style={styles.sectionTitle}>Saved Photos</Text>

            <FlatList
              data={photos}
              keyExtractor={(item) => item.id.toString()}
              renderItem={renderPhotoItem}
              ListEmptyComponent={
                <Text style={styles.emptyText}>
                  No photos yet. Take one to get started!
                </Text>
              }
              contentContainerStyle={{ paddingBottom: 24 }}
            />
          </View>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  center: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
  },
  title: {
    fontSize: 28,
    fontWeight: "bold",
    marginBottom: 8,
  },
  subtitle: {
    fontSize: 14,
    color: "#666",
    textAlign: "center",
  },
  map: {
    height: height * 0.4,
    width: "100%",
  },
  info: {
    flex: 1,
    width: "100%",
    padding: 16,
    backgroundColor: "#fff",
  },
  buttonRow: {
    flexDirection: "row",
    marginTop: 8,
    gap: 8,
  },
  buttonWrapper: {
    flex: 1,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: "bold",
    marginTop: 16,
    marginBottom: 8,
  },
  photoCard: {
    flexDirection: "row",
    backgroundColor: "#f9fafb",
    borderRadius: 10,
    marginBottom: 10,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: "#e5e7eb",
  },
  photoImage: {
    width: 80,
    height: 80,
  },
  photoInfo: {
    flex: 1,
    padding: 10,
    justifyContent: "center",
  },
  photoCoord: {
    fontSize: 12,
    color: "#374151",
  },
  photoDate: {
    fontSize: 11,
    color: "#6b7280",
    marginTop: 4,
  },
  emptyText: {
    color: "#9ca3af",
    textAlign: "center",
    marginTop: 12,
  },
  markerTouchArea: {
    width: 52,
    height: 52,
    alignItems: "center",
    justifyContent: "center",
  },
  markerOuter: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#2563eb",
    borderWidth: 3,
    borderColor: "#fff",
  },
  markerInner: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: "#fff",
  },
});
